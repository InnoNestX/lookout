import { createTest, inspectionSuite } from "@lookout/pw";
import { currentTarget } from "../targets/index.ts";

const target = currentTarget();
inspectionSuite(createTest(target), target);
