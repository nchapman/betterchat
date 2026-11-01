import { createContext } from 'react';
import type { AnswerSource } from './answer-source-entries';

export const AnswerSourcesContext = createContext<
  | {
      sources: AnswerSource[];
      open: (target: string, trigger: HTMLButtonElement) => void;
    }
  | undefined
>(undefined);
