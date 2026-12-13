import type { Asset, JobStatus, Outcome, Quantity, SessionStatus, Tenant } from '@/api/schemas';
import { companyEquivalent, readingInputText, unitLabel } from '@/features/session/units';

import type { ChipTone } from './Chip';
import type { IconName } from './Icon';

export function initials(name: string): string {
  // Uppercasing can expand a letter. Take one initial from each end after conversion.
  const words = name.trim().normalize('NFC').toUpperCase().split(/\s+/);
  const first = Array.from(words[0] ?? '')[0] ?? '';
  const last = words.length > 1 ? Array.from(words.at(-1) ?? '')[0] ?? '' : '';
  return first + last;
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

export function quantityText(q: Quantity, system?: Tenant['unit_system']): string {
  const entered = `${readingInputText(q.value)} ${unitLabel(q.unit)}`;
  const other = system && companyEquivalent(q, system);
  return other ? `${entered} (${other.value} ${unitLabel(other.unit)})` : entered;
}

export function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

// Estimate two lines of mixed-case text. Always let a longer name wrap,
// including at large type sizes, so similar sites stay distinguishable.
export function visitHeading(name: string, lineWidth: number, preferred: 'hero' | 'display' | 'title1') {
  if (lineWidth < 165) return 'headline';
  if (lineWidth < 205 || name.length > lineWidth / 6) return 'title3';
  if (name.length > lineWidth / 9) return 'title2';
  return preferred;
}

export function equipmentName(asset: { manufacturer_text: string; model_text: string } | null | undefined): string | null {
  if (!asset) {
    return null;
  }
  return `${asset.manufacturer_text} ${asset.model_text}`.trim();
}

type VisitAsset = Pick<Asset, 'manufacturer_text' | 'model_text' | 'serial' | 'site_name'>;

/** The title already identifies the equipment when there is no site name.
 * Reserve room for the serial suffix beside a long model and leave the
 * complete identifiers on the job and in the screen reader label. */
export function visitUnit(asset: VisitAsset | null | undefined) {
  const name = equipmentName(asset);
  const site = asset?.site_name?.trim();
  const unit = site && name !== site ? name : null;
  const serial = asset?.serial?.trim();
  if (!asset || !serial) return { caption: unit, spoken: unit };
  const digits = Array.from(serial);
  const model = unit ? Array.from(asset.model_text.trim()) : [];
  const modelLabel = model.length > 12 ? model.slice(0, 11).join('') + '…' : model.join('');
  const number = digits.length > 14 ? '…' + digits.slice(-12).join('') : serial;
  return {
    caption: [modelLabel, `S/N ${number}`].filter(Boolean).join(' · '),
    spoken: [unit, `Serial number ${serial}`].filter(Boolean).join('. '),
  };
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
