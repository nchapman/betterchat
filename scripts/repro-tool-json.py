#!/usr/bin/env python3
"""
Repro harness for truncated tool-call JSON on warp34.

Mirrors how BetterChat talks to the provider (plain OpenAI-compatible
chat completions with a `tools` array) and sends a general question that
invites a web search. Every tool call's arguments are classified so the
failure shape is visible, not just a pass/fail.

Usage: python3 scripts/repro-tool-json.py [--model qwen4-35b-a3b] [--n 20]
       [--base http://yeti:8080/v1] [--seed-arg <bad exemplar>] [--question "..."]
"""
import argparse
import json
import sys
import time
import urllib.request

TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "web_search",
            "description": (
                "Search the web with Parallel in a single call. Returns titles, "
                "URLs, publish dates, and markdown excerpts per result — the "
                "excerpts are often enough to answer without read_url."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "objective": {
                        "type": "string",
                        "description": (
                            "Describe the search goal in a concise, standalone "
                            "sentence. Name the key entity or topic."
                        ),
                    },
                    "queries": {
                        "type": "array",
                        "items": {"type": "string"},
                        "minItems": 1,
                        "maxItems": 5,
                        "description": (
                            "Provide 1-3 keyword queries of 3-6 words each. "
                            "Include the key entity or topic in every query. For "
                            "multiple queries, vary names, synonyms, or angles. "
                            "Do not use sentences, instructions, or site: operators."
                        ),
                    },
                },
                "required": ["objective", "queries"],
            },
        },
    }
]


def classify(raw: str) -> str:
    """Name the failure shape of one tool call's argument string."""
    if not raw.strip():
        return "EMPTY"
    try:
        obj = json.loads(raw)
    except json.JSONDecodeError as e:
        fixed = None
        for suffix in ("}", '"}', "']}"):
            try:
                obj = json.loads(raw + suffix)
                fixed = f"fixable_with_{suffix!r}"
                break
            except json.JSONDecodeError:
                pass
        else:
            return f"UNPARSEABLE({e.msg} @ {e.pos})"
    else:
        fixed = "valid"
    if not isinstance(obj, dict):
        return f"NOT_A_OBJECT({type(obj).__name__})"
    missing = [k for k in ("objective", "queries") if k not in obj]
    if fixed != "valid":
        return f"TRUNCATED({fixed}) missing={missing}"
    if missing:
        return f"VALID_BUT_MISSING{missing}"
    return "OK"


def call(base, model, messages, tools, timeout=180):
    body = {
        "model": model,
        "messages": messages,
        "tools": tools,
        "stream": False,
    }
    req = urllib.request.Request(
        f"{base}/chat/completions",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return json.load(res)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--base", default="http://yeti:8080/v1")
    p.add_argument("--model", default="qwen4-35b-a3b")
    p.add_argument("--n", type=int, default=20)
    p.add_argument(
        "--question",
        default="What's the latest stable version of Node.js, and is it an LTS release?",
    )
    p.add_argument(
        "--bad-exemplar",
        action="store_true",
        help=(
            "Seed the history with one bad tool call + its error to test in-context "
            "reinforcement. The server rejects history containing malformed JSON "
            "tool args (400), so the exemplar is valid JSON of the wrong shape: "
            "objective only, no queries array."
        ),
    )
    args = p.parse_args()

    messages = [
        {
            "role": "system",
            "content": "You are a helpful assistant. Use web_search when a question needs current information.",
        },
        {"role": "user", "content": args.question},
    ]
    if args.bad_exemplar:
        messages += [
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {
                        "id": "call_bad_0",
                        "type": "function",
                        "function": {
                            "name": "web_search",
                            "arguments": '{"objective":"Find the answer to the question"}',
                        },
                    }
                ],
            },
            {
                "role": "tool",
                "tool_call_id": "call_bad_0",
                "content": (
                    "Invalid input for tool web_search: [{\"code\":\"invalid_type\","
                    "\"expected\":\"array\",\"received\":\"undefined\","
                    "\"path\":[\"queries\"\"}]"
                ),
            },
        ]

    print(f"model={args.model} base={args.base} n={args.n} bad_exemplar={args.bad_exemplar}")
    print(f"question: {args.question!r}\n")
    counts: dict[str, int] = {}
    samples: dict[str, str] = {}
    durations = []
    for i in range(args.n):
        t0 = time.time()
        try:
            data = call(args.base, args.model, messages, TOOLS)
        except Exception as e:  # noqa: BLE001
            key = f"REQUEST_ERROR({type(e).__name__})"
            counts[key] = counts.get(key, 0) + 1
            samples.setdefault(key, str(e))
            continue
        durations.append(time.time() - t0)
        msg = data["choices"][0]["message"]
        calls = msg.get("tool_calls") or []
        if not calls:
            key = "NO_TOOL_CALL"
            counts[key] = counts.get(key, 0) + 1
            samples.setdefault(key, (msg.get("content") or "")[:160])
            print(f"{i:2d}: {key}")
            continue
        for c in calls:
            raw = c["function"].get("arguments") or ""
            key = classify(raw)
            counts[key] = counts.get(key, 0) + 1
            samples.setdefault(key, raw)
            print(f"{i:2d}: {key:<40} {raw[:110]!r}")

    print("\n=== summary ===")
    for key, n in sorted(counts.items(), key=lambda kv: -kv[1]):
        print(f"{n:3d}  {key}")
        print(f"      e.g. {samples[key][:200]!r}")
    if durations:
        print(f"\nlatency: min={min(durations):.1f}s max={max(durations):.1f}s")
    bad = sum(n for k, n in counts.items() if not k.startswith("OK"))
    print(f"\nFAILURE RATE: {bad}/{sum(counts.values())} tool calls")
    sys.exit(0)


if __name__ == "__main__":
    main()
