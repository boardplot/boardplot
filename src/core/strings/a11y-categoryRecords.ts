import { chartStrings } from '../strings';

export const EN = {
  // reader-facing wording linked only by its consumers.
  "date": "Date",
  "footnote": "Footnote",
  "shareOfTotal": "Share of total",
  "low": "Low",
  "high": "High",
  "midName": "Midpoint",
} as const;
const DE: { [K in keyof typeof EN]: string } = {
  // reader-facing wording linked only by its consumers.
  "date": "Datum",
  "footnote": "Fußnote",
  "shareOfTotal": "Anteil an der Summe",
  "low": "Niedrig",
  "high": "Hoch",
  "midName": "Mittelwert",
};

export const { chartString } = chartStrings(EN, DE);
