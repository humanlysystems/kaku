// Deferred: placeholder until this screen is built in the admin milestone.

import { pageHead } from "../components/ui";
import type { Screen } from "../router";

const screen: Screen = { rail: "projects", render: () => pageHead("Projects") };

export default screen;
