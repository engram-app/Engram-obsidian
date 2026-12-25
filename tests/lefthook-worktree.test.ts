import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

describe("lefthook in a worktree with nothing installed", () => {
	let dir = "";
	const run = (cwd: string, ...cmd: string[]) => {
		const env: Record<string, string | undefined> = {
			...process.env,
			LEFTHOOK_BIN: "",
			CI: "",
		};
		for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
		const { exitCode, stdout, stderr } = Bun.spawnSync(cmd, { cwd, env });
		if (exitCode !== 0) throw new Error(`${stdout}${stderr}`);
		return stdout.toString();
	};

	beforeAll(() => {
		dir = realpathSync(mkdtempSync(join(tmpdir(), "lefthook-wt-")));
		const main = join(dir, "main");
		mkdirSync(join(main, "src/sub"), { recursive: true });
		cpSync(join(root, ".githooks"), join(main, ".githooks"), { recursive: true });
		cpSync(join(root, "lefthook.yml"), join(main, "lefthook.yml"));
		writeFileSync(join(main, ".gitignore"), "node_modules\n");
		const git = [
			"git",
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.com",
			"-c",
			"commit.gpgsign=false",
			"-c",
			"core.hooksPath=/dev/null",
		];
		run(main, "git", "init", "-q", "-b", "main");
		run(main, ...git, "add", "-A");
		run(main, ...git, "commit", "-qm", "base");
		const arch = process.arch === "x64" ? "x64" : "arm64";
		const bin = join(main, `node_modules/lefthook-${process.platform}-${arch}/bin`);
		mkdirSync(bin, { recursive: true });
		writeFileSync(join(bin, "lefthook"), "#!/bin/sh\necho main-copy\n");
		chmodSync(join(bin, "lefthook"), 0o755);
		run(main, ...git, "worktree", "add", "-q", "--detach", join(dir, "wt"));
	});
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	test("uses the main checkout's lefthook and links node_modules", () => {
		const out = run(
			join(dir, "wt"),
			"sh",
			"-c",
			'. ./.githooks/lefthook-rc.sh; "$LEFTHOOK_BIN"; ls node_modules',
		);
		expect(out).toContain("main-copy");
		expect(out).toContain("lefthook-");
	});

	test("checks files directly under src/, not only those in folders", () => {
		const repo = join(dir, "main");
		writeFileSync(
			join(repo, "lefthook.yml"),
			`${readFileSync(join(root, "lefthook.yml"), "utf8")}\nprobe:\n  jobs:\n    - glob: "src/**/*.ts"\n      run: echo saw {files}\n      files: echo src/top.ts src/sub/deep.ts | tr ' ' '\\n'\n`,
		);
		writeFileSync(join(repo, "src/top.ts"), "");
		writeFileSync(join(repo, "src/sub/deep.ts"), "");
		expect(run(repo, join(root, "node_modules/.bin/lefthook"), "run", "probe")).toContain(
			"src/top.ts",
		);
	});

	test("type-checks a push that only deletes files", () => {
		const repo = join(dir, "main");
		const g = (...args: string[]) =>
			run(
				repo,
				"git",
				"-c",
				"user.name=t",
				"-c",
				"user.email=t@example.com",
				"-c",
				"commit.gpgsign=false",
				"-c",
				"core.hooksPath=/dev/null",
				...args,
			);
		cpSync(join(root, "lefthook.yml"), join(repo, "lefthook.yml"));
		writeFileSync(join(repo, "src/gone.ts"), "");
		writeFileSync(join(repo, "package.json"), '{"scripts":{"typecheck":"tsc"}}');
		g("add", "-A");
		g("commit", "-qm", "add");
		run(dir, "git", "init", "-q", "--bare", join(dir, "remote.git"));
		g("remote", "add", "origin", join(dir, "remote.git"));
		g("push", "-q", "-u", "origin", "HEAD");
		g("rm", "-q", "src/gone.ts");
		g("commit", "-qm", "delete");
		mkdirSync(join(repo, "node_modules/.bin"), { recursive: true });
		writeFileSync(join(repo, "node_modules/.bin/tsc"), "#!/bin/sh\necho types-ran\n");
		chmodSync(join(repo, "node_modules/.bin/tsc"), 0o755);
		const out = run(
			repo,
			"env",
			"LEFTHOOK_EXCLUDE=tests",
			join(root, "node_modules/.bin/lefthook"),
			"run",
			"pre-push",
		);
		expect(out).toContain("types-ran");
	});

	test("leaves no empty node_modules when it cannot be hardlinked", () => {
		const wt = join(dir, "wt");
		rmSync(join(wt, "node_modules"), { recursive: true, force: true });
		const bin = join(dir, "bin");
		mkdirSync(bin, { recursive: true });
		writeFileSync(join(bin, "cp"), '#!/bin/sh\nmkdir -p "$3"\nexit 1\n');
		writeFileSync(join(bin, "bun"), "#!/bin/sh\nexit 1\n");
		for (const name of ["cp", "bun"]) chmodSync(join(bin, name), 0o755);
		run(
			wt,
			"env",
			`PATH=${bin}:${process.env.PATH}`,
			"bash",
			".githooks/post-checkout",
			"0",
			"0",
			"1",
		);
		expect(existsSync(join(wt, "node_modules"))).toBe(false);
	});
});
