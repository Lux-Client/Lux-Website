/** Picture frame that leans towards the mouse, with a soft light under the cursor. Styles: .tilt in index.css. */
export default function Tilt({ children, className = '', strength = 5, style }) {
  const move = e => {
    if (e.pointerType !== 'mouse') return
    const box = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - box.left) / box.width
    const y = (e.clientY - box.top) / box.height
    const s = e.currentTarget.style
    s.setProperty('--ry', `${(x - 0.5) * strength}deg`)
    s.setProperty('--rx', `${(0.5 - y) * strength}deg`)
    s.setProperty('--mx', `${x * 100}%`)
    s.setProperty('--my', `${y * 100}%`)
  }
  const leave = e => {
    e.currentTarget.style.setProperty('--ry', '0deg')
    e.currentTarget.style.setProperty('--rx', '0deg')
  }
  // The outer box stays still, so the edge does not slip away from the cursor.
  return (
    <div className="tilt-area" onPointerMove={move} onPointerLeave={leave}>
      <div className={`tilt overflow-hidden ${className}`} style={style}>{children}</div>
    </div>
  )
}
