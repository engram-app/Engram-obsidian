/**
 * Tests: which route EngramApi sends an attachment through.
 *  - `direct_attachments` advertised: straight to storage, and any direct
 *    fallback trigger (DirectFallback) sends that file through the server
 *    route instead of failing the sync;
 *  - a file over one request's ceiling (11 MB) takes the chunked parts route
 *    when direct is off or refused. Before this, the plugin had no parts
 *    client, so such files never synced from Obsidian;
 *  - a heal push (`route: "server"`) never goes direct;
 *  - downloads use download-targets, falling back to `GET ?raw=1`.
 */
import { beforeEach, describe, expect, type Mock, mock, spyOn, test } from "bun:test";
import { requestUrl } from "obsidian";
import { EngramApi } from "../src/api";
import { DirectFallback } from "../src/attachment-transfer";

const mockRequestUrl = requestUrl as unknown as Mock<
	(opts: Record<string, unknown>) => Promise<unknown>
>;
const MB = 1_000_000;

const raw = (n: number) => new ArrayBuffer(n);
const done = (path: string) => ({ attachment: { path, content_hash: "H" } }) as never;

let api: EngramApi;
let upload: Mock<(...a: unknown[]) => Promise<unknown>>;
let chunked: Mock<(...a: unknown[]) => Promise<unknown>>;
let download: Mock<(...a: unknown[]) => Promise<unknown>>;

beforeEach(() => {
	mockRequestUrl.mockReset();
	mockRequestUrl.mockImplementation(async () => ({
		status: 200,
		json: done("server"),
		text: "{}",
		headers: {},
		arrayBuffer: new ArrayBuffer(0),
	}));
	api = new EngramApi("http://localhost:8000", "engram_testkey");
	api.setRawAttachmentUpload(true);
	upload = mock(async (path: unknown) => done(String(path)));
	chunked = mock(async (path: unknown) => done(String(path)));
	download = mock(async (path: unknown) => ({ path, bytes: raw(1), updated_at: "" }));
	Object.assign(api.transfer, { upload, chunkedUpload: chunked, download });
});

const posts = () =>
	mockRequestUrl.mock.calls.map(
		(c) => `${c[0].method} ${String(c[0].url).replace(/^.*\/api/, "")}`,
	);

describe("attachment formats (Engram#3001)", () => {
	test("the socket's attachment_formats reach the transfer; a backend switch forgets them", () => {
		const set = spyOn(api.transfer, "setAttachmentFormats");
		api.setAttachmentFormats([2, 3]);
		expect(set).toHaveBeenLastCalledWith([2, 3]);
		// Same backend (a settings save): kept, no join reply would restore them.
		api.updateConfig("http://localhost:8000", "engram_testkey");
		expect(set).toHaveBeenCalledTimes(1);
		api.updateConfig("http://other:8000", "engram_testkey");
		expect(set).toHaveBeenLastCalledWith(undefined);
	});
});

describe("upload routing", () => {
	test("direct advertised: the file goes straight to storage", async () => {
		api.setDirectAttachments(true);
		const resp = await api.pushAttachment("a.png", "", "image/png", 1, raw(10));
		expect(resp?.attachment.path).toBe("a.png");
		expect(upload).toHaveBeenCalledTimes(1);
		expect(posts()).toEqual([]);
	});

	test("direct not advertised: never direct", async () => {
		await api.pushAttachment("a.png", "", "image/png", 1, raw(10));
		expect(upload).not.toHaveBeenCalled();
		expect(posts()[0]).toStartWith("POST /attachments?");
	});

	test("a direct fallback (403 credential, flag off, drain) sends a small file through POST /attachments", async () => {
		api.setDirectAttachments(true);
		upload.mockImplementation(async () => {
			throw new DirectFallback("forbidden");
		});
		const resp = await api.pushAttachment("a.png", "", "image/png", 1, raw(10));
		expect(resp?.attachment.content_hash).toBe("H");
		expect(posts()[0]).toStartWith("POST /attachments?");
	});

	test("a direct fallback for a file over 11 MB takes the chunked parts route", async () => {
		api.setDirectAttachments(true);
		api.setChunkedAttachmentUpload(true);
		upload.mockImplementation(async () => {
			throw new DirectFallback("forbidden");
		});
		await api.pushAttachment("big.mov", "", "video/mp4", 1, raw(12 * MB));
		expect(chunked).toHaveBeenCalledTimes(1);
		expect(posts()).toEqual([]);
	});

	test("direct off: a file over 11 MB takes the chunked parts route, not a doomed POST", async () => {
		api.setChunkedAttachmentUpload(true);
		await api.pushAttachment("big.mov", "", "video/mp4", 1, raw(11 * MB + 1));
		expect(chunked).toHaveBeenCalledTimes(1);
		expect(posts()).toEqual([]);
	});

	test("exactly 11 MB still fits one raw request", async () => {
		api.setChunkedAttachmentUpload(true);
		await api.pushAttachment("edge.bin", "", "application/octet-stream", 1, raw(11 * MB));
		expect(chunked).not.toHaveBeenCalled();
		expect(posts()[0]).toStartWith("POST /attachments?");
	});

	test("without raw upload, a file past the JSON body takes the chunked route", async () => {
		api.setRawAttachmentUpload(false);
		api.setChunkedAttachmentUpload(true);
		await api.pushAttachment("mid.pdf", () => "x", "application/pdf", 1, raw(9 * MB));
		expect(chunked).toHaveBeenCalledTimes(1);
	});

	test("a heal push takes the server route even with direct advertised", async () => {
		api.setDirectAttachments(true);
		await api.pushAttachment("a.png", "", "image/png", 1, raw(10), "server");
		expect(upload).not.toHaveBeenCalled();
		expect(posts()[0]).toStartWith("POST /attachments?");
	});

	test("any other direct error is the upload's own, not a fallback", async () => {
		api.setDirectAttachments(true);
		upload.mockImplementation(async () => {
			throw Object.assign(new Error("Request failed, status 403"), {
				status: 403,
				text: '{"error":"read_only_vault"}',
			});
		});
		await expect(api.pushAttachment("a.png", "", "image/png", 1, raw(10))).rejects.toThrow();
		expect(posts()).toEqual([]);
	});

	test("a backend switch turns direct and chunked off until its join reply", async () => {
		api.setDirectAttachments(true);
		api.setChunkedAttachmentUpload(true);
		api.updateConfig("http://other:9000", "engram_testkey");
		// Nothing known about the new backend yet: the big file waits.
		await expect(
			api.pushAttachment("big.mov", "", "video/mp4", 1, raw(12 * MB)),
		).rejects.toThrow("waits for the server's upload features");
		expect(upload).not.toHaveBeenCalled();
		expect(chunked).not.toHaveBeenCalled();
	});
});

describe("the version an upload replaces (Engram-obsidian#662)", () => {
	const push = (size: number, route: "any" | "server" = "any") =>
		api.pushAttachment("a.png", "eA==", "image/png", 1, raw(size), route, "SEEN");
	const last = () => mockRequestUrl.mock.calls.at(-1)![0] as { url: string; body: unknown };
	const refuseRaw = () =>
		mockRequestUrl.mockImplementationOnce(async () => {
			throw Object.assign(new Error("Request failed, status 415"), { status: 415 });
		});

	test("goes with a direct upload", async () => {
		api.setAttachmentBaseHash(true);
		api.setDirectAttachments(true);
		await push(10);
		expect(upload.mock.calls[0]![4]).toBe("SEEN");
	});

	test("goes with a chunked upload, also after a direct fallback", async () => {
		api.setAttachmentBaseHash(true);
		api.setDirectAttachments(true);
		api.setChunkedAttachmentUpload(true);
		upload.mockImplementation(async () => {
			throw new DirectFallback("complete status=none");
		});
		await push(12 * MB);
		expect(chunked.mock.calls[0]![4]).toBe("SEEN");
	});

	test("goes in the query of a raw upload, a heal included", async () => {
		api.setAttachmentBaseHash(true);
		await push(10, "server");
		expect(new URL(last().url).searchParams.get("base_hash")).toBe("SEEN");
	});

	test("goes in the JSON body, also when a refused raw upload is sent again as JSON", async () => {
		api.setAttachmentBaseHash(true);
		refuseRaw();
		await push(10);
		expect(mockRequestUrl).toHaveBeenCalledTimes(2);
		expect(JSON.parse(String(last().body))).toMatchObject({ base_hash: "SEEN" });
	});

	test("a server that does not compare gets none on any route", async () => {
		await push(10);
		expect(last().url).not.toContain("base_hash");
		api.setRawAttachmentUpload(false);
		await push(10);
		expect(JSON.parse(String(last().body))).not.toHaveProperty("base_hash");
		api.setDirectAttachments(true);
		await push(10);
		expect(upload.mock.calls[0]![4]).toBeUndefined();
	});

	test("another server starts without it until its join reply", async () => {
		api.setAttachmentBaseHash(true);
		api.updateConfig("http://other:8000", "engram_testkey");
		api.setRawAttachmentUpload(true);
		await push(10);
		expect(last().url).not.toContain("base_hash");
	});
});

describe("download routing", () => {
	test("direct advertised: download-targets, opened locally", async () => {
		api.setDirectAttachments(true);
		await api.getAttachment("a.png");
		expect(download).toHaveBeenCalledTimes(1);
		expect(posts()).toEqual([]);
	});

	test("a direct fallback downloads through GET ?raw=1", async () => {
		api.setDirectAttachments(true);
		api.setRawAttachmentDownload(true);
		download.mockImplementation(async () => {
			throw new DirectFallback("via_server");
		});
		mockRequestUrl.mockImplementation(async () => ({
			status: 200,
			headers: { "x-engram-updated-at": "t", "x-engram-content-hash": "H" },
			arrayBuffer: raw(3),
			text: "",
			json: null,
		}));
		const got = await api.getAttachment("a.png");
		expect(got.content_hash).toBe("H");
		expect(posts()).toEqual(["GET /attachments/a.png?raw=1"]);
	});

	test("a 410 blob_missing from download-targets is thrown, not retried via the server", async () => {
		api.setDirectAttachments(true);
		download.mockImplementation(async () => {
			throw Object.assign(new Error("Request failed, status 410"), {
				status: 410,
				text: '{"code":"blob_missing"}',
			});
		});
		await expect(api.getAttachment("a.png")).rejects.toMatchObject({ status: 410 });
		expect(posts()).toEqual([]);
	});
});

describe("storage requests", () => {
	test("a transport error never carries the presigned URL's secrets", async () => {
		const url = "https://s3.test/b/k?X-Amz-Credential=AKIA&X-Amz-Signature=deadbeef";
		mockRequestUrl.mockImplementation(async () => {
			throw new Error(`net::ERR_CONNECTION_RESET ${url}`);
		});
		const storage = (api as unknown as { storageFetch: (r: unknown) => Promise<unknown> })
			.storageFetch;
		const e = (await storage({ method: "PUT", url, headers: {} }).catch((x) => x)) as Error;
		expect(e.message).not.toContain("deadbeef");
		expect(e.message).not.toContain("AKIA");
		expect(e.message).toContain("X-Amz-Signature=<redacted>");
	});

	test("storage gets no Engram credential", async () => {
		mockRequestUrl.mockImplementation(async () => ({ status: 200, arrayBuffer: raw(0) }));
		const storage = (api as unknown as { storageFetch: (r: unknown) => Promise<unknown> })
			.storageFetch;
		await storage({ method: "GET", url: "https://s3.test/x", headers: { Range: "bytes=0-1" } });
		const headers = mockRequestUrl.mock.calls[0]![0].headers as Record<string, string>;
		expect(headers).toEqual({ Range: "bytes=0-1" });
	});
});
