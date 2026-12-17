import { expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
import { getDb } from "@/lib/mongodb";
import { GET } from "./route";
it("returns only explicitly public successful statements for the selected race", async () => {
  const electionId = new ObjectId();
  const find = vi.fn().mockReturnValue({
    sort: () => ({
      limit: () => ({
        toArray: async () => [
          {
            _id: new ObjectId(),
            publicElectionPosition: { nppName: "Roe", candidateName: "Lee", stance: "oppose" },
            createdAt: new Date(0),
            characterId: "private",
          },
        ],
      }),
    }),
  });
  vi.mocked(getDb).mockResolvedValue({ collection: () => ({ find }) } as never);
  const response = await GET(new Request("http://localhost?view=public-positions"), {
    params: Promise.resolve({ id: electionId.toString() }),
  });
  const data = await response.json();
  expect(find).toHaveBeenCalledWith(
    { "publicElectionPosition.electionId": electionId, outcome: "success" },
    { projection: { publicElectionPosition: 1, createdAt: 1 } }
  );
  expect(data.positions[0]).toMatchObject({ nppName: "Roe", stance: "oppose" });
  expect(data.positions[0]).not.toHaveProperty("characterId");
});
