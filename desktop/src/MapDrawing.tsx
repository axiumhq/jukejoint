import { useEffect, useRef, type PointerEvent } from 'react';

export function MapDrawing({
  active,
  lines,
  change,
}: {
  active: boolean;
  lines: string[];
  change: (lines: string[]) => void;
}) {
  const draft = useRef<SVGPathElement>(null);
  const pointer = useRef<number | null>(null);
  function point(e: PointerEvent<SVGRectElement>) {
    const matrix = e.currentTarget.getScreenCTM()!;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
    return p.x.toFixed(1) + ' ' + p.y.toFixed(1);
  }
  function stop() {
    pointer.current = null;
    draft.current?.removeAttribute('d');
  }
  useEffect(() => {
    if (!active) stop();
  }, [active]);
  return (
    <g stroke="#fff067" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" fill="none" pointerEvents="none">
      {lines.map((d, i) => (
        <path key={i} d={d} vectorEffect="non-scaling-stroke" />
      ))}
      <path ref={draft} vectorEffect="non-scaling-stroke" />
      {active && (
        <rect
          width="1000"
          height="1000"
          stroke="none"
          pointerEvents="all"
          cursor="crosshair"
          onPointerDown={(e) => {
            e.stopPropagation();
            if (e.button !== 0 || pointer.current !== null) return;
            pointer.current = e.pointerId;
            e.currentTarget.setPointerCapture(e.pointerId);
            draft.current!.setAttribute('d', 'M' + point(e));
          }}
          onPointerMove={(e) => {
            if (pointer.current !== e.pointerId) return;
            const path = draft.current!;
            path.setAttribute('d', path.getAttribute('d') + ' L' + point(e));
          }}
          onPointerUp={(e) => {
            if (pointer.current !== e.pointerId) return;
            change([...lines, draft.current!.getAttribute('d') + ' L' + point(e)]);
            stop();
          }}
          onLostPointerCapture={(e) => {
            if (pointer.current === e.pointerId) stop();
          }}
        />
      )}
    </g>
  );
}
