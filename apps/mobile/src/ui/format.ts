import type { JobStatus, Outcome, Quantity, SessionStatus } from '@/api/schemas';
import { formatNumber, unitLabel } from '@/features/session/units';

import type { ChipTone } from './Chip';
import type { IconName } from './Icon';

export function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const first = Array.from(words[0] ?? '')[0] ?? '';
  const last = words.length > 1 ? Array.from(words.at(-1) ?? '')[0] ?? '' : '';
  return (first + last).toUpperCase();
}

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/** "Just now", "12 min ago", "3 h ago", "Yesterday", "Mon 8 Dec", "8 Dec 2025". */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) {
    return '';
  }
  const delta = now - then;
  if (delta < minute) {
    return 'Just now';
  }
  if (delta < hour) {
    return `${Math.floor(delta / minute)} min ago`;
  }
  const date = new Date(then);
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (then >= startOfToday) {
    return `${Math.floor(delta / hour)} h ago`;
  }
  if (then >= startOfToday - day) {
    return 'Yesterday';
  }
  const sameYear = date.getFullYear() === today.getFullYear();
  return new Intl.DateTimeFormat(undefined, sameYear && delta < 6 * day ? { weekday: 'short', day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' }).format(date);
}

/** A date-only value ("2021-04-12") stays on its day; anything else is an instant. */
function parseDay(value: string): Date | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (day) {
    return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
  }
  const instant = Date.parse(value);
  return Number.isNaN(instant) ? null : new Date(instant);
}

/** "Thursday, October 8" this year, "April 12, 2021" before then. */
export function calendarDate(value: string, { year = 'auto', now = Date.now() }: { year?: 'auto' | 'always'; now?: number } = {}): string {
  const date = parseDay(value);
  if (!date) {
    return '';
  }
  const showYear = year === 'always' || date.getFullYear() !== new Date(now).getFullYear();
  return new Intl.DateTimeFormat(undefined, showYear ? { day: 'numeric', month: 'long', year: 'numeric' } : { weekday: 'long', day: 'numeric', month: 'long' }).format(date);
}

export function longDate(now: number = Date.now()): string {
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(now));
}

export function dateTime(iso: string): string {
  const date = new Date(Date.parse(iso));
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date);
}

export function jobStatusLook(status: JobStatus): { label: string; tone: ChipTone; icon: IconName } {
  switch (status) {
    case 'open':
      return { label: 'Open', tone: 'brand', icon: 'circle-medium' };
    case 'in_progress':
      return { label: 'In progress', tone: 'unverified', icon: 'progress-clock' };
    case 'closed':
      return { label: 'Closed', tone: 'verified', icon: 'check' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'neutral', icon: 'cancel' };
  }
}

export function sessionStatusLabel(status: SessionStatus): string {
  return { active: 'Diagnosis in progress', concluded: 'Ready to close out', closed: 'Fix recorded', abandoned: 'Diagnosis ended' }[status];
}

export function outcomeLook(outcome: Outcome | null | undefined): { label: string; tone: ChipTone; icon: IconName } {
  switch (outcome) {
    case 'held':
      return { label: 'Fix held', tone: 'verified', icon: 'check-decagram' };
    case 'callback':
      return { label: 'Callback', tone: 'danger', icon: 'undo-variant' };
    case 'pending':
      return { label: 'Waiting on outcome', tone: 'neutral', icon: 'timer-sand' };
    default:
      return { label: 'Outcome unknown', tone: 'neutral', icon: 'help-circle-outline' };
  }
}

export function quantityText(q: Quantity): string {
  return `${formatNumber(q.value)} ${unitLabel(q.unit)}`;
}

export function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function equipmentName(asset: { manufacturer_text: string; model_text: string } | null | undefined): string | null {
  if (!asset) {
    return null;
  }
  return `${asset.manufacturer_text} ${asset.model_text}`.trim();
}

export const skipReasonLabels = {
  unsafe: 'Not safe to do',
  no_access: "Can't reach it",
  no_tool: "Don't have the tool",
  not_applicable: "Doesn't apply to this unit",
  other: 'Something else',
} as const;

export const feedbackReasonLabels = {
  wrong_unit_type: 'Wrong for this type of unit',
  already_checked: 'Already checked this',
  unsafe_suggestion: 'Unsafe suggestion',
  inaccurate_citation: 'Source does not say that',
  other: 'Something else',
} as const;

export const abandonReasonLabels = {
  fixed_without_app: 'Fixed it without the app',
  wrong_asset: 'Wrong unit',
  escalated: 'Escalated to someone else',
  other: 'Something else',
} as const;
