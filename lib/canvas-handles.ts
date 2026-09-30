/** React Flow measures connection radius in canvas units, so compensate for zoom. */
export function connectionUiForZoom(zoom: number) {
  const level = Number.isFinite(zoom) && zoom > 0 ? Math.max(0.18, Math.min(2.4, zoom)) : 1;
  return {
    handleSize: Math.round(22 / level),
    dotSize: Math.round(10 / level),
    addOffset: Math.round(32 / level),
    addSize: Math.round(19 / level),
    addIconSize: Math.round(12 / level),
    connectionRadius: Math.round(30 / level),
  };
}
