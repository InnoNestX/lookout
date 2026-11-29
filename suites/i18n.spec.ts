import { createTest, i18nSuite } from "@lookout/pw";
import { currentTarget } from "../targets/index.ts";

const target = currentTarget();
i18nSuite(createTest(target), target);
