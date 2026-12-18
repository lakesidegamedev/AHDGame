import { describe, expect, it } from "vitest";
import { resolveCharacterAvatarUrl, type AvatarUserSource } from "./avatarUrl";

describe("resolveCharacterAvatarUrl", () => {
  it("prefers the character's uploaded avatar over the Discord picture", () => {
    expect(
      resolveCharacterAvatarUrl(
        { avatarUrl: "  /api/uploads/avatars/abc.png  " },
        { discordId: "111", discordAvatar: "hash" }
      )
    ).toBe("/api/uploads/avatars/abc.png");
  });

  it("never uses a Google picture even when the account has one", () => {
    const googleOnly = {
      googleAvatar: "https://lh3.googleusercontent.com/a",
      discordId: null,
      discordAvatar: null,
    };
    expect(resolveCharacterAvatarUrl({ avatarUrl: null }, googleOnly)).toBeNull();
  });

  it("falls back to the Discord avatar when the character has no uploaded portrait", () => {
    expect(
      resolveCharacterAvatarUrl(
        { avatarUrl: "" },
        { discordId: "111257138529112064", discordAvatar: "ca920a12503acd8fa5684e995387aaf1" }
      )
    ).toBe(
      "https://cdn.discordapp.com/avatars/111257138529112064/ca920a12503acd8fa5684e995387aaf1.png"
    );
  });

  it("uses Discord's default embed avatar when the hash is missing", () => {
    expect(
      resolveCharacterAvatarUrl(
        { avatarUrl: undefined },
        { discordId: "111257138529112064", discordAvatar: null }
      )
    ).toBe("https://cdn.discordapp.com/embed/avatars/4.png");
  });

  it("returns null when the player has no character or Discord picture", () => {
    const noPicture: AvatarUserSource = { discordId: null };
    expect(resolveCharacterAvatarUrl({ avatarUrl: null }, noPicture)).toBeNull();
    expect(resolveCharacterAvatarUrl(null, undefined)).toBeNull();
  });
});
