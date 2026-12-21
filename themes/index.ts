// The bundled themes, compiled into the Worker. Templates never run from storage or user input.

import type { ThemeName } from "../src/db/settings";
import type { Theme } from "../src/render/types";
import iki from "./iki/index";
import ma from "./ma/index";
import minimal from "./minimal/index";
import night from "./night/index";
import satori from "./satori/index";

export const THEMES: Record<ThemeName, Theme> = { minimal, night, iki, ma, satori };

/** The theme for a setting value; an unknown name falls back to Minimal rather than failing a build. */
export const themeFor = (name: string): Theme => THEMES[name as ThemeName] ?? minimal;
