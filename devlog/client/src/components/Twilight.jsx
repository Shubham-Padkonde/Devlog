import { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';

// Hand-position the glints in the negative space around the moon and clouds.
const stars = [
  [6, 31, 9], [11, 12, 6], [15, 29, 6], [23, 14, 13], [25, 17, 5],
  [29, 33, 8], [35, 7, 7], [52, 10, 6], [67, 14, 11], [78, 7, 6], [94, 21, 8],
];

export default function Twilight() {
  const [paused, setPaused] = useState(() => localStorage.getItem('pauseSky') === '1');
  const scene = useRef(null);
  useEffect(() => {
    if (paused) return;
    const media = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
    const sky = scene.current;
    function track(event) {
      if (!media.matches) return;
      sky.style.setProperty('--drift', (event.clientX / innerWidth - 0.5) * 24 + 'px');
    }
    window.addEventListener('pointermove', track);
    return () => window.removeEventListener('pointermove', track);
  }, [paused]);

  return (
    <>
      <div ref={scene} className="twilight" aria-hidden="true" data-paused={paused}>
        <div className="sky" />
        <div className="starlight">
          <svg className="moon" viewBox="0 0 100 100">
            <path fill="#fff6df" d="M36 5A47 47 0 1 0 95 64A42 42 0 1 1 36 5Z" />
          </svg>
          {stars.map(([x, y, size], i) => (
            <i key={x} style={{ left: x + '%', top: y + '%', width: size, animationDelay: -i * 1.7 + 's' }} />
          ))}
          <span className="meteor" />
          <span className="meteor second" />
        </div>
        <div className="ridge" />
      </div>
      <button
        type="button"
        className="sky-toggle"
        aria-label={paused ? 'Play background animation' : 'Pause background animation'}
        title={paused ? 'Play animation' : 'Pause animation'}
        onClick={() => {
          localStorage.setItem('pauseSky', paused ? '0' : '1');
          setPaused(!paused);
        }}
      >
        {paused ? <Play size={16} fill="currentColor" /> : <Pause size={16} fill="currentColor" />}
      </button>
    </>
  );
}
