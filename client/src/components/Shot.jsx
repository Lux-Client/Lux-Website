const BASE = '/resources/screenshots'

/** A real screenshot of the launcher or the game (16:9 for the game, 17:10 for the launcher). */
export default function Shot({ name, alt, width = 1920, height = 1080, priority = false, className = '', sizes = '(min-width: 1152px) 1088px, 100vw' }) {
  return (
    <img
      src={`${BASE}/${name}.webp`}
      srcSet={`${BASE}/${name}-800.webp 800w, ${BASE}/${name}.webp ${width}w`}
      sizes={sizes}
      alt={alt}
      width={width}
      height={height}
      loading={priority ? 'eager' : 'lazy'}
      fetchpriority={priority ? 'high' : undefined}
      decoding="async"
      draggable={false}
      className={`block h-auto w-full select-none ${className}`}
    />
  )
}
