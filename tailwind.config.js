export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: { extend: {} },
  darkMode: "class",
  // `hover:` utilities only apply with a real hover (mouse / trackpad), like
  // the :hover rules in styles.css: @media (hover: hover) and (pointer: fine).
  future: { hoverOnlyWhenSupported: true },
  plugins: [],
};