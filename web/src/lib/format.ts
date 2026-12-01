const RECENT_WINDOW_MS = 10 * 60_000;

const money = (amount: number | null, currency: string | null = "USD"): string =>
  amount === null ? "—" : new Intl.NumberFormat("en-US", { style: "currency", currency: currency ?? "USD", maximumFractionDigits: 0 }).format(amount);

const compactMoney = (amount: number): string =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 }).format(amount);

const timeAgo = (iso: string): string => {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
};

const isRecent = (iso: string | null): boolean => iso !== null && Date.now() - new Date(iso).getTime() < RECENT_WINDOW_MS;

const greetingOf = (date: Date): string => {
  const hour = date.getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
};

// A name as words: "objectType", "pinned_globally" and "fetch-pipelines" read
// as "Object type", "Pinned globally" and "Fetch pipelines".
const wordsOf = (name: string): string => {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, (_match, before: string, capital: string) => `${before} ${capital.toLowerCase()}`)
    .replace(/[-_]+/g, " ")
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const countOf = (value: number): string => new Intl.NumberFormat("en-US").format(value);

const FILE_SIZE_UNITS = ["bytes", "KB", "MB", "GB"];

const fileSizeOf = (bytes: number): string => {
  const unit = Math.min(Math.floor(Math.log(Math.max(bytes, 1)) / Math.log(1024)), FILE_SIZE_UNITS.length - 1);
  const size = bytes / 1024 ** unit;
  return `${unit === 0 ? size : size.toFixed(size < 10 ? 1 : 0)} ${FILE_SIZE_UNITS[unit]}`;
};

// A length of time as it reads on a clock: "45 s", "3 min 05 s", "1 h 02 min".
const durationOf = (milliseconds: number): string => {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const twoDigits = (value: number): string => String(value).padStart(2, "0");
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${twoDigits(seconds % 60)} s`;
  return `${Math.floor(seconds / 3600)} h ${twoDigits(Math.floor((seconds % 3600) / 60))} min`;
};

export { compactMoney, countOf, durationOf, fileSizeOf, greetingOf, isRecent, money, timeAgo, wordsOf };
