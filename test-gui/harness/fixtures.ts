import {
  explainLocalApiError,
  loadFixtures,
  loadFixtureState,
  syncFixtures,
  verifyFixtureState,
} from "./lib/fixtures";
import { LocalApiClient } from "./lib/localApi";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check");
  const fixtures = await loadFixtures();
  const client = new LocalApiClient();

  try {
    const info = await client.getServerInfo();
    console.log(
      `Local API: server ${info.serverID}, API ${info.version ?? "unknown"}`,
    );
    if (checkOnly) {
      const status = await verifyFixtureState(client, fixtures);
      if (!status.ok) {
        console.error(status.reason);
        process.exitCode = 1;
        return;
      }
      console.log("Fixtures are up to date.");
      return;
    }

    console.log("Syncing Local API fixtures...");
    const state = await syncFixtures(client, fixtures);
    console.log(
      `Fixtures synced: ${Object.keys(state.itemKeys).length} items, ${state.collectionKeys.length} collections.`,
    );
    console.log(`State: test-gui/.state/fixtures.local.json`);
    const latest = await loadFixtureState();
    if (latest) {
      console.log(`Fixture SHA: ${latest.fixtureSha.slice(0, 16)}...`);
    }
  } catch (error) {
    console.error(explainLocalApiError(error));
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
