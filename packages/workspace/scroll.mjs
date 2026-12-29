/** Scroll calculations and animation for score viewports. */
const easeOutCubic = (t) => 1 - (1 - t) ** 3;
const calculateCenterScrollTop = (container, cursorEl, targetRatio = 0.33) => {
  const cursorRect = cursorEl.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  const lineCenterY = cursorRect.top + cursorRect.height / 2;
  const containerFocusY = containerRect.top + containerRect.height * targetRatio;
  const deltaY = lineCenterY - containerFocusY;
  const scaleY = container.clientHeight > 0 ? containerRect.height / container.clientHeight : 1;
  const layoutDeltaY = scaleY > 0 ? deltaY / scaleY : deltaY;
  const targetScrollTop = container.scrollTop + layoutDeltaY;
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  return Math.max(0, Math.min(maxScroll, targetScrollTop));
};
const animateScrollTo = (container, targetScrollTop, durationMs = 200, onComplete) => {
  const startScrollTop = container.scrollTop;
  const distance = targetScrollTop - startScrollTop;
  if (Math.abs(distance) < 1 || durationMs <= 0) {
    container.scrollTop = targetScrollTop;
    onComplete?.();
    return { cancel: () => {
    } };
  }
  const startTime = performance.now();
  let animationFrameId = null;
  let cancelled = false;
  const step = (currentTime) => {
    if (cancelled) return;
    const elapsed = currentTime - startTime;
    const progress = Math.min(1, elapsed / durationMs);
    const ease = easeOutCubic(progress);
    container.scrollTop = progress === 1 ? targetScrollTop : startScrollTop + distance * ease;
    if (progress < 1) {
      animationFrameId = requestAnimationFrame(step);
    } else {
      animationFrameId = null;
      onComplete?.();
    }
  };
  animationFrameId = requestAnimationFrame(step);
  return {
    cancel: () => {
      cancelled = true;
      if (animationFrameId !== null) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
      }
    }
  };
};
const calculateCenterScrollLeft = (container, targetEl) => {
  const targetRect = targetEl.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  const targetCenterX = targetRect.left + targetRect.width / 2;
  const containerCenterX = containerRect.left + containerRect.width / 2;
  const deltaX = targetCenterX - containerCenterX;
  const scaleX = container.clientWidth > 0 ? containerRect.width / container.clientWidth : 1;
  const layoutDeltaX = scaleX > 0 ? deltaX / scaleX : deltaX;
  const targetScrollLeft = container.scrollLeft + layoutDeltaX;
  const maxScroll = Math.max(0, container.scrollWidth - container.clientWidth);
  return Math.max(0, Math.min(maxScroll, targetScrollLeft));
};
const animateHorizontalScrollTo = (container, targetScrollLeft, durationMs = 200, onComplete) => {
  const startScrollLeft = container.scrollLeft;
  const distance = targetScrollLeft - startScrollLeft;
  if (Math.abs(distance) < 1 || durationMs <= 0) {
    container.scrollLeft = targetScrollLeft;
    onComplete?.();
    return { cancel: () => {
    } };
  }
  const startTime = performance.now();
  let animationFrameId = null;
  let cancelled = false;
  const step = (currentTime) => {
    if (cancelled) return;
    const elapsed = currentTime - startTime;
    const progress = Math.min(1, elapsed / durationMs);
    const ease = easeOutCubic(progress);
    container.scrollLeft = progress === 1 ? targetScrollLeft : startScrollLeft + distance * ease;
    if (progress < 1) {
      animationFrameId = requestAnimationFrame(step);
    } else {
      animationFrameId = null;
      onComplete?.();
    }
  };
  animationFrameId = requestAnimationFrame(step);
  return {
    cancel: () => {
      cancelled = true;
      if (animationFrameId !== null) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
      }
    }
  };
};
export {
  animateHorizontalScrollTo,
  animateScrollTo,
  calculateCenterScrollLeft,
  calculateCenterScrollTop,
  easeOutCubic
};
