import { createTest, apiSuite } from "@lookout/pw";
import { currentTarget } from "../targets/index.ts";

const target = currentTarget();
apiSuite(createTest(target), target);
