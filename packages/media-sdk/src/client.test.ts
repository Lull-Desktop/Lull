import { describe, expect, test } from "vitest";

import { createMediaClient } from "./client.js";
import { LullMediaError } from "./errors.js";
import { MEDIA_PROTOCOL } from "./protocol.js";
import { DEFAULT_SMART_SHUFFLE_CONFIG } from "./smart-shuffle.js";
import { createMemoryTransport } from "./testing.js";
import type { Page, TrackSummary } from "./types.js";

const track: TrackSummary = {
  id: "trk_1",
  title: "雨",
  artists: ["Lull"],
  source: "local",
  available: true,
  hasCover: false,
};

const page: Page<TrackSummary> = {
  items: [track],
  total: 1,
  page: 1,
  pageSize: 50,
  hasMore: false,
};

describe("media client", () => {
  test("sends a protocol 1 request and parses the result", async () => {
    const transport = createMemoryTransport((request) => {
      expect(request.protocol).toBe(MEDIA_PROTOCOL);
      expect(request.namespace).toBe("library");
      expect(request.method).toBe("listTracks");
      expect(request.args).toMatchObject({ keyword: "雨", page: 1 });
      return page;
    });
    const media = createMediaClient({ transport });

    const result = await media.library.listTracks({ keyword: "雨", page: 1 });

    expect(result.items[0]?.title).toBe("雨");
    expect(transport.requests).toHaveLength(1);
  });

  test("throws a typed error for a failed response", async () => {
    const transport = createMemoryTransport(() => {
      throw new LullMediaError({
        code: "capability.denied",
        message: "没有权限",
      });
    });
    const media = createMediaClient({ transport });

    await expect(media.library.listSources()).rejects.toMatchObject({
      code: "capability.denied",
    });
  });

  test("adds the request id and preserves caller args", async () => {
    const transport = createMemoryTransport(() => ({ removed: true }));
    const media = createMediaClient({ transport });

    await expect(media.library.removeSource("src_1")).resolves.toBe(true);
    expect(transport.requests[0]?.requestId).toMatch(/.+/);
    expect(transport.requests[0]?.args).toEqual({ sourceId: "src_1" });
  });

  test("routes cover URL and genre reads", async () => {
    const transport = createMemoryTransport((request) => {
      if (request.method === "getCoverUrl") {
        return { url: "asset://localhost/cover.jpg" };
      }
      return ["Ambient", "Jazz"];
    });
    const media = createMediaClient({ transport });

    await expect(media.library.getCoverUrl("trk_1")).resolves.toBe(
      "asset://localhost/cover.jpg",
    );
    await expect(media.library.listGenres()).resolves.toEqual([
      "Ambient",
      "Jazz",
    ]);
    expect(transport.requests[0]?.args).toEqual({ trackId: "trk_1" });
  });

  test("routes player, queue and noise methods with the expected args", async () => {
    const transport = createMemoryTransport((request) => {
      if (request.namespace === "player") {
        return { status: "playing", track, positionMs: 0 };
      }
      if (request.namespace === "queue") {
        return { trackIds: ["trk_1"], revision: 1 };
      }
      return {
        sessionId: "noise",
        active: true,
        master: 0.5,
        muted: false,
        layers: [],
        sleep: { timerMinutes: 0 },
        revision: 1,
      };
    });
    const media = createMediaClient({ transport });

    await media.player.play("trk_1");
    await media.player.seek(1200.6);
    await media.queue.add("trk_1", 0);
    await media.noise.setLayer("rain", { enabled: true, volume: 0.4 });
    await media.player.setAdvanceList(["trk_1", "trk_2"]);

    expect(transport.requests.map((request) => request.method)).toEqual([
      "play",
      "seek",
      "add",
      "setLayer",
      "setAdvanceList",
    ]);
    expect(transport.requests[0]?.args).toEqual({ trackId: "trk_1" });
    expect(transport.requests[1]?.args).toEqual({ positionMs: 1201 });
    expect(transport.requests[2]?.args).toEqual({ trackId: "trk_1", index: 0 });
    expect(transport.requests[3]?.args).toEqual({
      soundId: "rain",
      enabled: true,
      volume: 0.4,
    });
    expect(transport.requests[4]?.args).toEqual({
      trackIds: ["trk_1", "trk_2"],
    });
  });

  test("reads and writes the smart shuffle config", async () => {
    const next = {
      ...DEFAULT_SMART_SHUFFLE_CONFIG,
      experience: {
        ...DEFAULT_SMART_SHUFFLE_CONFIG.experience,
        randomness: 90,
      },
    };
    const transport = createMemoryTransport((request) => {
      expect(request.namespace).toBe("player");
      return request.method === "getSmartShuffleConfig"
        ? DEFAULT_SMART_SHUFFLE_CONFIG
        : next;
    });
    const media = createMediaClient({ transport });

    await expect(media.player.getSmartShuffleConfig()).resolves.toEqual(
      DEFAULT_SMART_SHUFFLE_CONFIG,
    );
    await expect(media.player.setSmartShuffleConfig(next)).resolves.toEqual(
      next,
    );
    expect(transport.requests.map((request) => request.method)).toEqual([
      "getSmartShuffleConfig",
      "setSmartShuffleConfig",
    ]);
    expect(transport.requests[1]?.args).toEqual({ config: next });
  });

  test("routes shuffle profile methods", async () => {
    const profile = {
      id: "user:1",
      name: "夜航",
      builtin: false,
      config: DEFAULT_SMART_SHUFFLE_CONFIG,
    };
    const summary = {
      id: profile.id,
      name: profile.name,
      builtin: false,
      active: true,
    };
    const transport = createMemoryTransport((request) => {
      if (request.method === "listShuffleProfiles") return [summary];
      if (request.method === "deleteShuffleProfile") return { removed: true };
      return profile;
    });
    const media = createMediaClient({ transport });

    await expect(media.player.listShuffleProfiles()).resolves.toEqual([
      summary,
    ]);
    await expect(media.player.getShuffleProfile()).resolves.toEqual(profile);
    await expect(
      media.player.activateShuffleProfile(profile.id),
    ).resolves.toEqual(profile);
    await expect(
      media.player.saveShuffleProfile({
        profileId: profile.id,
        name: profile.name,
        config: profile.config,
      }),
    ).resolves.toEqual(profile);
    await expect(media.player.deleteShuffleProfile(profile.id)).resolves.toBe(
      true,
    );

    expect(transport.requests.map((request) => request.method)).toEqual([
      "listShuffleProfiles",
      "getShuffleProfile",
      "activateShuffleProfile",
      "saveShuffleProfile",
      "deleteShuffleProfile",
    ]);
    expect(transport.requests[1]?.args).toEqual({});
    expect(transport.requests[2]?.args).toEqual({ profileId: profile.id });
    expect(transport.requests[3]?.args).toEqual({
      profileId: profile.id,
      name: profile.name,
      config: profile.config,
    });
  });

  test("routes output volume through the system namespace", async () => {
    const transport = createMemoryTransport((request) => {
      expect(request.namespace).toBe("system");
      return {
        volume: request.method === "getOutput" ? 0.5 : 0.7,
        muted: false,
      };
    });
    const media = createMediaClient({ transport });

    await expect(media.system.getOutput()).resolves.toEqual({
      volume: 0.5,
      muted: false,
    });
    await expect(media.system.setOutput({ volume: 0.7 })).resolves.toEqual({
      volume: 0.7,
      muted: false,
    });
    expect(transport.requests.map((request) => request.method)).toEqual([
      "getOutput",
      "setOutput",
    ]);
    expect(transport.requests[1]?.args).toEqual({ volume: 0.7 });
  });

  test("routes playlists, favorites and history", async () => {
    const transport = createMemoryTransport((request) => {
      if (request.namespace === "playlists") {
        if (request.method === "list") return [];
        return {
          id: "pl_1",
          name: "Mix",
          trackCount: 0,
          createdAt: 1,
          updatedAt: 2,
          entries: [],
        };
      }
      if (request.namespace === "favorites") {
        return { items: [], total: 0, page: 1, pageSize: 50, hasMore: false };
      }
      return { cleared: 0 };
    });
    const media = createMediaClient({ transport });

    await media.playlists.list();
    await media.playlists.create("Mix");
    await media.playlists.addTrack("pl_1", "trk_1");
    await media.favorites.set("trk_1", true);
    await media.history.clear();

    expect(transport.requests.map((request) => request.method)).toEqual([
      "list",
      "create",
      "addTrack",
      "set",
      "clear",
    ]);
    expect(transport.requests[1]?.args).toEqual({
      name: "Mix",
      description: undefined,
    });
    expect(transport.requests[2]?.args).toEqual({
      playlistId: "pl_1",
      trackId: "trk_1",
    });
    expect(transport.requests[3]?.args).toEqual({
      trackId: "trk_1",
      favorite: true,
    });
  });

  test("routes Noise session and track methods", async () => {
    const transport = createMemoryTransport((request) => {
      if (request.method === "addTrack") {
        return {
          id: "track-1",
          assetId: "noise:builtin:rain",
          name: "Rain",
          state: "stopped",
          volume: 0.7,
          enabled: true,
          loop: true,
          positionMs: 0,
          order: 0,
        };
      }
      return {
        id: "session-1",
        state: "idle",
        masterVolume: 0.75,
        muted: false,
        tracks: [],
        sleep: { timerMinutes: 0 },
        revision: 1,
        createdAt: 1,
      };
    });
    const media = createMediaClient({ transport });

    await media.noise.session.getCurrent();
    await media.noise.session.play();
    await media.noise.tracks.add("noise:builtin:rain");
    await media.noise.tracks.configureEnvironment("track-1", {
      type: "rain",
      intensity: 0.5,
      anchors: [
        { assetId: "drizzle", intensity: 0 },
        { assetId: "storm", intensity: 1 },
      ],
    });
    await media.noise.tracks.setIntensity("track-1", 0.8);
    await media.noise.tracks.setVolume("track-1", 0.4);
    await media.noise.tracks.setEnabled("track-1", false);
    await media.noise.tracks.reorder("track-1", 0);
    await media.noise.session.getEnvironmentTargets();

    expect(transport.requests.map((request) => request.method)).toEqual([
      "getSession",
      "playSession",
      "addTrack",
      "configureTrackEnvironment",
      "setTrackIntensity",
      "setTrackVolume",
      "setTrackEnabled",
      "reorderTracks",
      "getEnvironmentTargets",
    ]);
    expect(transport.requests[2]?.args).toEqual({
      assetId: "noise:builtin:rain",
    });
    expect(transport.requests[3]?.args).toMatchObject({
      trackId: "track-1",
      environment: { type: "rain", intensity: 0.5 },
    });
    expect(transport.requests[4]?.args).toEqual({
      trackId: "track-1",
      intensity: 0.8,
    });
    expect(transport.requests[5]?.args).toEqual({
      trackId: "track-1",
      volume: 0.4,
    });
    expect(transport.requests[6]?.args).toEqual({
      trackId: "track-1",
      enabled: false,
    });
  });

  test("routes Noise library methods", async () => {
    const transport = createMemoryTransport((request) => {
      if (request.method === "listAssets") {
        return { items: [], total: 0, page: 1, pageSize: 30, hasMore: false };
      }
      if (request.method === "revalidateAssets") {
        return { checked: 2, missing: 1, restored: 0 };
      }
      return {
        id: "asset-1",
        name: "Rain",
        mediaKind: "file",
        format: "wav",
        sizeBytes: 10,
        tags: [],
        favorite: true,
        status: "available",
        source: "local",
        capabilities: { loop: true, seek: true, fade: true },
        createdAt: 1,
        updatedAt: 2,
      };
    });
    const media = createMediaClient({ transport });

    await media.noise.library.listAssets({
      keyword: "rain",
      favoriteOnly: true,
    });
    await media.noise.library.setAssetFavorite("asset-1", true);
    await media.noise.library.importAssets({ paths: ["rain.wav"] });
    await media.noise.library.updateAsset("asset-1", {
      name: "Rain",
      categoryId: null,
    });
    await media.noise.library.removeAsset("asset-1");
    await media.noise.library.revalidateAssets();

    expect(transport.requests.map((request) => request.method)).toEqual([
      "listAssets",
      "setAssetFavorite",
      "importAssets",
      "updateAsset",
      "removeAsset",
      "revalidateAssets",
    ]);
    expect(transport.requests[0]?.args).toEqual({
      keyword: "rain",
      favoriteOnly: true,
    });
    expect(transport.requests[2]?.args).toEqual({ paths: ["rain.wav"] });
    expect(transport.requests[3]?.args).toEqual({
      assetId: "asset-1",
      name: "Rain",
      categoryId: null,
    });
  });

  test("routes Noise taxonomy CRUD", async () => {
    const transport = createMemoryTransport((request) => {
      if (request.method === "createTag" || request.method === "updateTag") {
        return {
          id: "tag-1",
          name: "Rain",
          assetCount: 0,
          sourceType: "user",
        };
      }
      if (
        request.method === "createCategory" ||
        request.method === "updateCategory"
      ) {
        return {
          id: "cat-1",
          name: "Weather",
          sortOrder: 100,
          assetCount: 0,
          sourceType: "user",
        };
      }
      return { removed: true };
    });
    const media = createMediaClient({ transport });

    await media.noise.library.createCategory({ name: "Weather" });
    await media.noise.library.updateCategory("cat-1", { name: "Climate" });
    await media.noise.library.deleteCategory("cat-1");
    await media.noise.library.createTag("Rain");
    await media.noise.library.updateTag("tag-1", "Storm");
    await media.noise.library.deleteTag("tag-1");

    expect(transport.requests.map((request) => request.method)).toEqual([
      "createCategory",
      "updateCategory",
      "deleteCategory",
      "createTag",
      "updateTag",
      "deleteTag",
    ]);
    expect(transport.requests[1]?.args).toEqual({
      categoryId: "cat-1",
      name: "Climate",
    });
    expect(transport.requests[4]?.args).toEqual({
      tagId: "tag-1",
      name: "Storm",
    });
  });

  test("routes folder methods", async () => {
    const transport = createMemoryTransport((request) => {
      if (request.method === "list") {
        return [
          {
            id: "src_1",
            name: "Pop",
            rootPath: "C:\\Music\\Pop",
            recursive: true,
            status: "available",
            trackCount: 128,
            createdAt: 1,
            updatedAt: 1,
          },
        ];
      }
      if (request.method === "getTracks") {
        return {
          items: [{ ...track, relativePath: "song.mp3" }],
          total: 1,
          page: 1,
          pageSize: 200,
          hasMore: false,
        };
      }
      if (request.method === "addSingles") {
        return {
          folder: {
            id: "src_singles",
            name: "Imported songs",
            recursive: false,
            status: "available",
            trackCount: 1,
            createdAt: 1,
            updatedAt: 1,
          },
          added: 1,
          updated: 0,
          skipped: 0,
          failed: 0,
          errors: [],
        };
      }
      if (request.method === "remove") return { removed: true };
      if (request.method === "cancelScan") return { cancelled: true };
      if (request.method === "scan") {
        return { jobId: "scan_1", sourceId: "src_1", status: "running" };
      }
      return {
        id: "src_1",
        name: "Pop",
        rootPath: "C:\\Music\\Pop",
        recursive: false,
        status: "available",
        trackCount: 0,
        createdAt: 1,
        updatedAt: 1,
      };
    });
    const media = createMediaClient({ transport });

    await expect(media.folders.list()).resolves.toHaveLength(1);
    await media.folders.add({ recursive: false });
    await expect(
      media.folders.addSingles({ name: "Imported songs" }),
    ).resolves.toMatchObject({ added: 1 });
    await media.folders.rename("src_1", "My Pop");
    await expect(media.folders.remove("src_1")).resolves.toBe(true);
    await media.folders.scan("src_1");
    await expect(media.folders.cancelScan("src_1")).resolves.toBe(true);
    await expect(
      media.folders.getTracks("src_1", { pageSize: 200 }),
    ).resolves.toMatchObject({ total: 1 });

    expect(transport.requests.map((request) => request.namespace)).toEqual([
      "folders",
      "folders",
      "folders",
      "folders",
      "folders",
      "folders",
      "folders",
      "folders",
    ]);
    expect(transport.requests[1]?.args).toEqual({ recursive: false });
    expect(transport.requests[2]?.args).toEqual({ name: "Imported songs" });
    expect(transport.requests[3]?.args).toEqual({
      folderId: "src_1",
      name: "My Pop",
    });
    expect(transport.requests[7]?.args).toEqual({
      pageSize: 200,
      folderId: "src_1",
    });
  });

  test("routes folders.removeTrack with the single-import folder id", async () => {
    const transport = createMemoryTransport((request) => {
      expect(request.namespace).toBe("folders");
      expect(request.method).toBe("removeTrack");
      return { removed: true };
    });
    const media = createMediaClient({ transport });

    await expect(
      media.folders.removeTrack("src_singles", "trk_1"),
    ).resolves.toBe(true);
    expect(transport.requests[0]?.args).toEqual({
      folderId: "src_singles",
      trackId: "trk_1",
    });
  });

  test("routes Noise preset methods", async () => {
    const transport = createMemoryTransport((request) => {
      if (request.method === "listPresets") {
        return { items: [], total: 0, page: 1, pageSize: 20, hasMore: false };
      }
      if (request.method === "loadPreset") {
        return { resolved: [], missing: [] };
      }
      if (request.method === "exportPreset") {
        return { fileName: "night.lull-noise.json" };
      }
      if (request.method === "importPreset") {
        return { preset: { id: "preset-1" }, tracks: [] };
      }
      if (request.method === "setPresetFavorite") {
        return { id: "preset-1", name: "Night" };
      }
      return { preset: { id: "preset-1" }, tracks: [] };
    });
    const media = createMediaClient({ transport });

    await media.noise.presets.listPresets({ favoriteOnly: true });
    await media.noise.presets.savePreset({ name: "Night" });
    await media.noise.presets.updatePreset("preset-1", { name: "Night 2" });
    await media.noise.presets.deletePreset("preset-1");
    await media.noise.presets.loadPreset("preset-1");
    await media.noise.presets.exportPreset("preset-1", "out.json");
    await media.noise.presets.importPreset("in.json");
    await media.noise.presets.mapPresetTrack(
      "preset-1",
      "track-1",
      "asset-1",
      1,
    );
    await media.noise.presets.setPresetFavorite("preset-1", true);

    expect(transport.requests.map((request) => request.method)).toEqual([
      "listPresets",
      "savePreset",
      "updatePreset",
      "deletePreset",
      "loadPreset",
      "exportPreset",
      "importPreset",
      "mapPresetTrack",
      "setPresetFavorite",
    ]);
    expect(transport.requests[0]?.args).toEqual({ favoriteOnly: true });
    expect(transport.requests[5]?.args).toEqual({
      presetId: "preset-1",
      path: "out.json",
    });
    expect(transport.requests[7]?.args).toEqual({
      presetId: "preset-1",
      presetTrackId: "track-1",
      assetId: "asset-1",
      anchorIndex: 1,
    });
  });
  test("preset environment updates include the expected version and copies use persisted preset IDs", async () => {
    const transport = createMemoryTransport(() => ({
      preset: { id: "copy" },
      tracks: [],
    }));
    const media = createMediaClient({ transport });
    const patch = {
      name: "Rain",
      expectedUpdatedAt: 42,
      trackEnvironments: [
        {
          presetTrackId: "preset-track",
          environment: {
            type: "rain",
            intensity: 0.5,
            anchors: [
              { assetId: "a", intensity: 0 },
              { assetId: "b", intensity: 1 },
            ],
          },
        },
      ],
    };
    await media.noise.presets.updatePreset("preset", patch);
    await media.noise.presets.duplicatePreset("builtin", { name: "Copy" });
    expect(transport.requests.map((r) => [r.method, r.args])).toEqual([
      ["updatePreset", { presetId: "preset", ...patch }],
      ["duplicatePreset", { presetId: "builtin", name: "Copy" }],
    ]);
  });
});
