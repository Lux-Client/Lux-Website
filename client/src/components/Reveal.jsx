import { motion, useReducedMotion } from 'framer-motion'

/** Slides its content in once, when it is scrolled into view. x/y: where it comes from, in px. */
export default function Reveal({ children, className, x = 0, y = 28, delay = 0 }) {
  const still = useReducedMotion()
  return (
    <motion.div
      className={className}
      initial={still ? false : { opacity: 0, x, y }}
      whileInView={{ opacity: 1, x: 0, y: 0 }}
      viewport={{ once: true, margin: '0px 0px -80px 0px' }}
      transition={{ duration: 0.7, delay, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.div>
  )
}
