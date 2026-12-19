export interface SideQuestion {
  question: string;
  quote?: string;
}

export interface SideExchange extends SideQuestion {
  answer: string;
}

export interface SideRequest extends SideQuestion {
  history: SideExchange[];
}

export type SideReply =
  | { type: "delta"; text: string }
  | { type: "answer"; text: string }
  | { type: "error"; text: string };

export const SIDE_QUESTION_LIMIT = 4000;
export const SIDE_QUOTE_LIMIT = 12000;
export const SIDE_HISTORY_LIMIT = 16000;
