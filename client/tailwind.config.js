/** @type {import('tailwindcss').Config} */

// Every colour is a variable from index.css, so the light and the dark theme share one set of
// class names. "white" means "the text colour": dark on the light theme, light on the dark one.
const token = name => `rgb(var(--${name}) / <alpha-value>)`

export default {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        white: token('fg'),
        primary: token('accent'),
        'primary-dark': token('accent-strong'),
        'primary-light': token('accent-hover'),
        surface: token('surface'),
        'surface-2': token('surface-2'),
        'surface-3': token('surface-3'),
        background: token('bg'),
        well: 'rgb(var(--fg) / 0.045)',
        border: 'rgb(var(--fg) / 0.1)',
        gray: {
          200: token('gray-200'),
          300: token('gray-300'),
          400: token('gray-400'),
          500: token('gray-500'),
          600: token('gray-500'),
        },
      },
      // Orange text needs more contrast than an orange button.
      textColor: {
        black: 'rgb(var(--on-accent) / <alpha-value>)',
        primary: token('accent-text'),
        'primary-light': token('accent-text'),
      },
      fontFamily: {
        sans: ['Figtree Variable', 'Figtree', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono Variable', 'JetBrains Mono', 'monospace'],
      },
      opacity: { 3: '0.03', 4: '0.04', 6: '0.06', 8: '0.08', 12: '0.12', 14: '0.14', 18: '0.18' },
      boxShadow: {
        'glow-sm': 'none',
        'glow': 'none',
        'glow-lg': 'none',
        'glow-xl': 'none',
        'card': 'var(--shadow-card)',
        'shot': 'var(--shadow-shot)',
      },
      backgroundImage: {
        'gradient-radial': 'radial-gradient(var(--tw-gradient-stops))',
      },
      keyframes: {
        'shot-in': { from: { opacity: 0, transform: 'scale(1.04)' }, to: { opacity: 1, transform: 'none' } },
        'icon-in': { from: { opacity: 0, transform: 'rotate(-90deg) scale(.5)' }, to: { opacity: 1, transform: 'none' } },
        'fade-up': { from: { opacity: 0, transform: 'translateY(16px)' }, to: { opacity: 1, transform: 'none' } },
      },
      animation: {
        'shot-in': 'shot-in .5s cubic-bezier(.22,1,.36,1)',
        'icon-in': 'icon-in .35s cubic-bezier(.22,1,.36,1)',
        'fade-up': 'fade-up .6s cubic-bezier(.22,1,.36,1) both',
      },
    },
  },
  plugins: [],
}
