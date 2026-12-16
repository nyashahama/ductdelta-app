// Synthetic worksheet only. Days are relative to the start of field use.
// Count each repair once, even if the unit came back more than once.
interface Repair {
  closed: number;
  returns: { after: number; related: boolean }[];
  missingHistory?: boolean;
}

export function summarizeRepairs(repairs: Repair[], day: number, window: 30 | 90) {
  const counts = { eligible: 0, incomplete: 0, waiting: 0, any: 0, related: 0 };
  for (const repair of repairs) {
    if (day - repair.closed < window) {
      counts.waiting++;
    } else if (repair.missingHistory) {
      counts.incomplete++;
    } else {
      counts.eligible++;
      const visits = repair.returns.filter((visit) => visit.after <= window);
      if (visits.length) counts.any++;
      if (visits.some((visit) => visit.related)) counts.related++;
    }
  }
  return counts;
}
