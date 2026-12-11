type Scan = { manufacturer: { value: string | null }; model: { value: string | null } };

export function matchesScan(scan: Scan | undefined, make: string, model: string): boolean {
  const same = (original: string | null, current: string) =>
    !!original?.trim() && original.trim().toLowerCase() === current.trim().toLowerCase();
  return !!scan && same(scan.manufacturer.value, make) && same(scan.model.value, model);
}
