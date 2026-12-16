import { ColyseusTestServer, boot } from "@colyseus/testing";

import appConfig from "../src/app.config.js";
import { __setVerifierForTest } from "../src/identity.js";

// Tests have no Bloxity tokens: take the claimed id as verified.
__setVerifierForTest(async (_token, claimed) => claimed);

// One test server for every test file: booting appConfig twice in one mocha run breaks the second
// boot. Mocha's --exit tears it down at the end. TEST_PORT picks another port when 2568 is busy.
let server: Promise<ColyseusTestServer<typeof appConfig>> | null = null;
const port = Number(process.env.TEST_PORT);
// boot() always listens on 2568 for a ready-made server like appConfig, so another port is set up here.
const start = async () => (await appConfig.listen(port), new ColyseusTestServer(appConfig));
export const testServer = () => (server ??= port ? start() : boot(appConfig));
