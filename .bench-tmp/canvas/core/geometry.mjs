const elementBounds = (el) => ({
  x1: el.x,
  y1: el.y,
  x2: el.x + el.width,
  y2: el.y + el.height
});
const boundsContain = (b, x, y) => x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2;
const elementContainsPoint = (el, x, y) => boundsContain(elementBounds(el), x, y);
const boundsOf = (elements) => {
  if (elements.length === 0) return null;
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const el of elements) {
    if (el.x < x1) x1 = el.x;
    if (el.y < y1) y1 = el.y;
    const ex = el.x + el.width;
    const ey = el.y + el.height;
    if (ex > x2) x2 = ex;
    if (ey > y2) y2 = ey;
  }
  return { x1, y1, x2, y2 };
};
const zoomAtPointer = (zoom, scrollX, scrollY, pointerX, pointerY, deltaY, factor = 0.1) => {
  const direction = Math.sign(deltaY);
  const next = Math.min(10, Math.max(0.1, zoom * (1 - direction * factor)));
  if (next === zoom) return null;
  const ratio = next / zoom;
  return {
    zoom: next,
    scrollX: pointerX + (scrollX - pointerX) * ratio,
    scrollY: pointerY + (scrollY - pointerY) * ratio
  };
};
const boundsOverlap = (a, b) => !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
export {
  boundsContain,
  boundsOf,
  boundsOverlap,
  elementBounds,
  elementContainsPoint,
  zoomAtPointer
};
