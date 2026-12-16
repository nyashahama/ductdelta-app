import type { Asset, JobStatus, Outcome, Quantity, SessionStatus, Tenant } from '@/api/schemas';
import { companyEquivalent, readingInputText, unitLabel } from '@/features/session/units';
import { commonText, reasonText, statusText } from '@/messages';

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
      return { label: statusText.open, tone: 'brand', icon: 'circle-medium' };
    case 'in_progress':
      return { label: statusText.inProgress, tone: 'unverified', icon: 'progress-clock' };
    case 'closed':
      return { label: statusText.closed, tone: 'verified', icon: 'check' };
    case 'cancelled':
      return { label: statusText.cancelled, tone: 'neutral', icon: 'cancel' };
  }
}

export function sessionStatusLabel(status: SessionStatus): string {
  return {
    active: statusText.active,
    concluded: statusText.concluded,
    closed: statusText.closedDiagnosis,
    abandoned: statusText.ended,
  }[status];
}

export function outcomeLook(outcome: Outcome | null | undefined, source?: 'labeller' | 'lead' | null): { label: string; tone: ChipTone; icon: IconName } {
  // Older saved copies could earn a held label from unrelated company activity.
  if (outcome === 'held' && source !== 'lead') outcome = 'unknown';
  switch (outcome) {
    case 'held':
      return { label: statusText.held, tone: 'verified', icon: 'check-decagram' };
    case 'callback':
      return { label: source === 'lead' ? statusText.callback : statusText.possibleCallback, tone: 'danger', icon: 'undo-variant' };
    case 'pending':
      return { label: statusText.pending, tone: 'neutral', icon: 'timer-sand' };
    default:
      return { label: statusText.unknown, tone: 'neutral', icon: 'help-circle-outline' };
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
    caption: [modelLabel, commonText.serialShort(number)].filter(Boolean).join(' · '),
    spoken: [unit, commonText.serialSpoken(serial)].filter(Boolean).join('. '),
  };
}

export const skipReasonLabels = {
  unsafe: reasonText.unsafe,
  no_access: reasonText.noAccess,
  no_tool: reasonText.noTool,
  not_applicable: reasonText.notApplicable,
  other: reasonText.other,
} as const;

export const feedbackReasonLabels = {
  wrong_unit_type: reasonText.wrongUnitType,
  already_checked: reasonText.checked,
  unsafe_suggestion: reasonText.unsafeSuggestion,
  inaccurate_citation: reasonText.inaccurateSource,
  other: reasonText.other,
} as const;

export const abandonReasonLabels = {
  fixed_without_app: reasonText.fixedIndependently,
  wrong_asset: reasonText.wrongUnit,
  escalated: reasonText.escalated,
  other: reasonText.other,
} as const;
