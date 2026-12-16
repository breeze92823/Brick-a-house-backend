import { ColyseusTestServer, boot } from "@colyseus/testing";

import appConfig from "../src/app.config.js";
import { __setVerifierForTest } from "../src/identity.js";

// Tests have no Bloxity tokens: take the claimed id as verified.
__setVerifierForTest(async (_token, claimed) => claimed);

// One test server for every test file: booting appConfig twice in one mocha run breaks the second
// boot. Mocha's --exit tears it down at the end.
let server: Promise<ColyseusTestServer<typeof appConfig>> | null = null;
export const testServer = () => (server ??= boot(appConfig));
