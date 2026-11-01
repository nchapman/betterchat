# Bundled PDF font

`NotoSans-Regular.ttf` is the unmodified Noto Sans regular TrueType font from
[notofonts/noto-fonts](https://github.com/notofonts/noto-fonts), downloaded from
`hinted/ttf/NotoSans/NotoSans-Regular.ttf`. Its SIL Open Font License is included
as `OFL.txt`. Builds use this committed artifact, not a runtime download.

SHA-256:

```text
b85c38ecea8a7cfb39c24e395a4007474fa5a4fc864f6ee33309eb4948d232d5
```

PDF exports embed a subset of this font. Missing glyphs are represented as
explicit Unicode escapes rather than silently replaced. The font covers common
Latin, Greek, and Cyrillic text, not all Unicode scripts or emoji. See
`docs/pdf-export.md` for export limits and fidelity boundaries.
