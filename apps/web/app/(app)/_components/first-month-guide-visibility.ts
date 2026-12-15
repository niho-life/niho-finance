export function shouldRenderFirstMonthGuide(
  guide: { visible: boolean; allDone: boolean } | null,
  forceOpen: boolean,
): boolean {
  if (!guide) return false;
  return guide.visible || (forceOpen && !guide.allDone);
}
