/**
 * Apple Pencil / 指タッチ / マウス を厳格に分離し、
 * パーム誤爆・2本指ピンチ誤描画・Safari長押し干渉を防ぐ入力ルーター。
 */
export function attachPointerRouter(element, handlers) {
  const activeTouches = new Map(); // pointerId -> { x, y }
  let activePenId = null;
  let lastPenUpAt = 0;
  let isPinching = false;
  let lastPinchDist = 0;
  let lastPinchMid = null;
  let isMousePanning = false;
  let lastPanPt = null;
  let spaceHeld = false;

  const getCooldown = () => handlers.getPalmCooldownMs?.() ?? 220;

  function localPoint(e) {
    const rect = element.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      pressure: e.pressure && e.pressure > 0 ? e.pressure : (e.pointerType === 'pen' ? 0.5 : 0.5),
      tiltX: e.tiltX || 0,
      tiltY: e.tiltY || 0,
      t: e.timeStamp || performance.now(),
    };
  }

  function extractSamples(e) {
    const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
    if (coalesced && coalesced.length > 0) {
      return coalesced.map((ce) => localPoint(ce));
    }
    return [localPoint(e)];
  }

  function pinchMetrics() {
    const pts = [...activeTouches.values()];
    if (pts.length < 2) return null;
    const dx = pts[1].x - pts[0].x;
    const dy = pts[1].y - pts[0].y;
    return {
      dist: Math.hypot(dx, dy),
      mid: { x: (pts[0].x + pts[1].x) * 0.5, y: (pts[0].y + pts[1].y) * 0.5 },
    };
  }

  function onPointerDown(e) {
    // ペン描画・消しゴム優先、手のひら完全無視
    if (e.pointerType === 'pen') {
      if (isPinching) {
        isPinching = false;
        activeTouches.clear();
      }
      e.preventDefault();
      element.setPointerCapture?.(e.pointerId);
      activePenId = e.pointerId;
      handlers.onStrokeStart?.(localPoint(e), 'pen');
      return;
    }

    if (e.pointerType === 'touch') {
      // ペン接地中 or 離脱直後クールダウン中は手のひらを無視
      if (activePenId !== null) return;
      if (performance.now() - lastPenUpAt < getCooldown()) return;

      e.preventDefault();
      const pt = localPoint(e);
      activeTouches.set(e.pointerId, { x: pt.x, y: pt.y });

      if (activeTouches.size === 2) {
        // 2本指ピンチ開始 -> もし1本指描画中ならキャンセルしてズーム優先
        handlers.onStrokeCancel?.();
        const m = pinchMetrics();
        if (m) {
          isPinching = true;
          lastPinchDist = m.dist;
          lastPinchMid = m.mid;
        }
        return;
      }

      if (activeTouches.size === 1) {
        const mode = handlers.getTool?.();
        if (mode === 'pan') {
          isMousePanning = true;
          lastPanPt = pt;
        } else {
          // 指での単筆描画も対応（手のひら抑止はクールダウン＋2本指切替で防御）
          element.setPointerCapture?.(e.pointerId);
          handlers.onStrokeStart?.(pt, 'touch');
        }
      }
      return;
    }

    // マウス操作（PCテスト向け）
    const pt = localPoint(e);
    const tool = handlers.getTool?.();
    if (e.button === 1 || spaceHeld || tool === 'pan') {
      e.preventDefault();
      element.setPointerCapture?.(e.pointerId);
      isMousePanning = true;
      lastPanPt = pt;
    } else if (e.button === 0) {
      e.preventDefault();
      element.setPointerCapture?.(e.pointerId);
      activePenId = e.pointerId;
      handlers.onStrokeStart?.(pt, 'mouse');
    }
  }

  function onPointerMove(e) {
    if (e.pointerType === 'pen' && e.pointerId === activePenId) {
      e.preventDefault();
      handlers.onStrokeMove?.(extractSamples(e));
      return;
    }

    if (e.pointerType === 'touch') {
      if (activePenId !== null) return;
      if (!activeTouches.has(e.pointerId)) return;
      const pt = localPoint(e);
      activeTouches.set(e.pointerId, { x: pt.x, y: pt.y });

      if (isPinching && activeTouches.size >= 2) {
        e.preventDefault();
        const m = pinchMetrics();
        if (m && lastPinchDist > 4 && lastPinchMid) {
          const factor = m.dist / lastPinchDist;
          handlers.onPinch?.({
            factor,
            mid: m.mid,
            dx: m.mid.x - lastPinchMid.x,
            dy: m.mid.y - lastPinchMid.y,
          });
          lastPinchDist = m.dist;
          lastPinchMid = m.mid;
        }
        return;
      }

      if (isMousePanning && lastPanPt && activeTouches.size === 1) {
        e.preventDefault();
        handlers.onPan?.({ dx: pt.x - lastPanPt.x, dy: pt.y - lastPanPt.y });
        lastPanPt = pt;
        return;
      }

      if (activeTouches.size === 1) {
        e.preventDefault();
        handlers.onStrokeMove?.(extractSamples(e));
      }
      return;
    }

    if (isMousePanning && lastPanPt) {
      e.preventDefault();
      const pt = localPoint(e);
      handlers.onPan?.({ dx: pt.x - lastPanPt.x, dy: pt.y - lastPanPt.y });
      lastPanPt = pt;
    } else if (e.pointerId === activePenId) {
      e.preventDefault();
      handlers.onStrokeMove?.(extractSamples(e));
    }
  }

  function onPointerUp(e) {
    if (e.pointerType === 'pen' && e.pointerId === activePenId) {
      activePenId = null;
      lastPenUpAt = performance.now();
      handlers.onStrokeEnd?.(localPoint(e));
      return;
    }

    if (e.pointerType === 'touch') {
      const wasSingle = activeTouches.size === 1 && !isPinching;
      activeTouches.delete(e.pointerId);
      if (activeTouches.size < 2) {
        isPinching = false;
        lastPinchDist = 0;
        lastPinchMid = null;
      }
      if (activeTouches.size === 0) {
        if (isMousePanning) {
          isMousePanning = false;
          lastPanPt = null;
        } else if (wasSingle) {
          handlers.onStrokeEnd?.(localPoint(e));
        }
      }
      return;
    }

    if (isMousePanning) {
      isMousePanning = false;
      lastPanPt = null;
    } else if (e.pointerId === activePenId) {
      activePenId = null;
      handlers.onStrokeEnd?.(localPoint(e));
    }
  }

  function onWheel(e) {
    e.preventDefault();
    const rect = element.getBoundingClientRect();
    const anchor = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    if (e.ctrlKey || e.metaKey) {
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      handlers.onPinch?.({ factor, mid: anchor, dx: 0, dy: 0 });
    } else {
      handlers.onPan?.({ dx: -e.deltaX, dy: -e.deltaY });
    }
  }

  function onKeyDown(e) {
    if (e.code === 'Space' && !isEditableTarget(e.target)) {
      spaceHeld = true;
    }
  }
  function onKeyUp(e) {
    if (e.code === 'Space') {
      spaceHeld = false;
    }
  }

  element.addEventListener('pointerdown', onPointerDown, { passive: false });
  element.addEventListener('pointermove', onPointerMove, { passive: false });
  element.addEventListener('pointerup', onPointerUp);
  element.addEventListener('pointercancel', onPointerUp);
  element.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  return () => {
    element.removeEventListener('pointerdown', onPointerDown);
    element.removeEventListener('pointermove', onPointerMove);
    element.removeEventListener('pointerup', onPointerUp);
    element.removeEventListener('pointercancel', onPointerUp);
    element.removeEventListener('wheel', onWheel);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
  };
}

function isEditableTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
}
