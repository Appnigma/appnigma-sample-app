import type { PlainStatus } from "../types/ui.types";

const PILL_TONES = {
  good: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  waiting: "bg-amber-50 text-amber-800 ring-amber-600/20",
  bad: "bg-rose-50 text-rose-700 ring-rose-600/20",
  quiet: "bg-slate-50 text-slate-600 ring-slate-500/20",
};

// Where something is, in plain words, coloured by how it is going.
const TonePill = ({ status }: { status: PlainStatus }) => (
  <span className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${PILL_TONES[status.tone]}`}>{status.label}</span>
);

export { TonePill };
