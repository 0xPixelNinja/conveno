import manifest from "../package.json" with { type: "json" };

export const PACKAGE_NAME = "@conveno/cli";
export const VERSION: string = manifest.version;
