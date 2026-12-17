import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const generate = () => randomBytes(32).toString("hex");
const code = generate();
writeFileSync(
  ".env",
  [
    "PORTIVA_KEY=" + generate(),
    "PGPASSWORD=" + generate(),
    "SETUP_CODE=" + code,
    "",
  ].join("\n"),
  { mode: 0o600, flag: "wx" },
);
console.log("Save .env privately. First admin setup code:", code);
