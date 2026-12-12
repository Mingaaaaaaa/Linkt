const sameElements = (a, b) => a.length === b.length && a.every((el, i) => el === b[i]);
const cloneElements = (elements) => elements.map((el) => ({ ...el }));
const pushSnapshot = (stack, elements, limit) => {
  const last = stack[stack.length - 1];
  if (last && sameElements(last.elements, elements))
    return stack;
  const next = [...stack, { elements: cloneElements(elements) }];
  return next.length > limit ? next.slice(next.length - limit) : next;
};
export {
  cloneElements,
  pushSnapshot,
  sameElements
};
