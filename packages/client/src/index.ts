export type { ClientErrorKind, ConnectOptions } from "./connect.js";
export { ClientError, connect } from "./connect.js";
export type { ServiceStartEnv } from "./service-start.js";
export {
  LABEL,
  loginStartSkipped,
  plistFile,
  startViaServiceManager,
  startWait,
  UNIT,
  unitFile,
} from "./service-start.js";
export { startViaWmi } from "./win-start.js";
