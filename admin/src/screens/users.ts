// Deferred: placeholder until this screen is built in the admin milestone.

import { pageHead } from "../components/ui";
import type { Screen } from "../router";

const screen: Screen = { rail: "users", render: () => pageHead("Users") };

export default screen;
