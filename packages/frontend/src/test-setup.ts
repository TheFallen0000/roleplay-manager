import "@testing-library/jest-dom/vitest"
import { afterEach } from "vitest"
import { cleanup } from "@testing-library/react"

// Testing Library cannot auto-register cleanup with `globals: false`, so each
// test file would otherwise keep the DOM from every previous render mounted.
afterEach(() => cleanup())

// jsdom does not implement matchMedia, but the shadcn sidebar (and the theme
// provider) read it on mount. Tests only need a non-matching default.
if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia
}
