import { readFile, writeFile } from "node:fs/promises";
import { Binary, BSON } from "mongodb";
import { decodeActionArchive } from "@/lib/retention/actionLogs";

async function main() {
  const [archivePath, descriptorPath, outputPath] = process.argv.slice(2);
  if (!archivePath || !descriptorPath || !outputPath) {
    throw new Error(
      "Usage: recover-action-log-archive <encrypted part> <descriptor EJSON> <new NDJSON file>"
    );
  }
  const [payload, descriptorJson] = await Promise.all([
    readFile(archivePath),
    readFile(descriptorPath, "utf8"),
  ]);
  const descriptor = BSON.EJSON.parse(descriptorJson, { relaxed: false });
  if (!(descriptor?.key instanceof Binary) || descriptor.key.buffer.byteLength !== 32) {
    throw new Error("The matching action archive descriptor must contain its binary recovery key");
  }
  const records = decodeActionArchive(payload, descriptor.key);
  const output = records
    .map((record) => BSON.EJSON.stringify(record, { relaxed: false }))
    .join("\n");
  await writeFile(outputPath, output + "\n", { mode: 0o600, flag: "wx" });
  console.log(`Recovered ${records.length} action records to the requested file`);
}

void main().catch(() => {
  // Avoid printing errors from credential-bearing or player-data files.
  console.error(
    "Action archive recovery failed. Check the input files and choose a new output path."
  );
  process.exitCode = 1;
});
