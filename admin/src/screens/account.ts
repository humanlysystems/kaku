// Deferred: placeholder until this screen is built in the admin milestone.

import { pageHead } from "../components/ui";
import type { Screen } from "../router";

const screen: Screen = { rail: "account", render: () => pageHead("Account") };

export default screen;
