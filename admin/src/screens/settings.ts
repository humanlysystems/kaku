// Deferred: placeholder until this screen is built in the admin milestone.

import { pageHead } from "../components/ui";
import type { Screen } from "../router";

const screen: Screen = { rail: "settings", render: () => pageHead("Settings") };

export default screen;
