import type { Asset } from '@/api/schemas';

type Scan = { manufacturer: { value: string | null }; model: { value: string | null } };

export function matchesScan(scan: Scan | undefined, make: string, model: string): boolean {
  const same = (original: string | null, current: string) =>
    !!original?.trim() && original.trim().toLowerCase() === current.trim().toLowerCase();
  return !!scan && same(scan.manufacturer.value, make) && same(scan.model.value, model);
}

/** Same key as nameplate identification. Serial numbers are case-sensitive. */
export function sameUnit(unit: Pick<Asset, 'manufacturer_text' | 'serial'>, make: string, serial: string) {
  return !!make.trim() && !!serial.trim() && unit.serial === serial.trim()
    && unit.manufacturer_text.toLowerCase() === make.trim().toLowerCase();
}
