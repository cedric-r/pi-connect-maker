const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

let ytdl = null;
let ffmpeg = null;
let sharp = null;
function lazyLoadYtdl() {
	if (ytdl == null) {
		ytdl = require('@distube/ytdl-core');
	}
	return ytdl;
}
function lazyLoadFfmpeg() {
	if (ffmpeg == null) {
		ffmpeg = require('fluent-ffmpeg');
	}
	return ffmpeg;
}
function lazyLoadSharp() {
	if (sharp == null) {
		sharp = require('sharp');
	}
	return sharp;
}

// For testing
const WRITE_DIRECT = false;

const gameData = {
	meta: {},
	connections: [],
	sequences: [],
	walls: [],
	vowels: []
};

const cacheDir = './cache';
if (!fs.existsSync(cacheDir))
	fs.mkdirSync(cacheDir);

function getImage(url) {
	return new Promise((resolve, reject) => {
		const hash = url.replace(/\//g, '-');
		const filepath = path.join(cacheDir, hash);
		function returnFile() {
			const res = fs.readFileSync(filepath, 'utf-8');
			resolve(res);
		}
		if (fs.existsSync(filepath)) {
			console.log(`[image] using cached copy of ${url}: ${filepath}`);
			returnFile();
			return;
		}
		console.log(`[image] downloading from ${url}`);
		const resizeAndReturn = (buf, contentType) => {
			lazyLoadSharp()(buf)
			.resize(256, 256, {
				fit: 'inside'
			}).toBuffer().then((data) => {
				fs.writeFileSync(filepath,
					'data:' + contentType +
					';base64,' + data.toString('base64'));
				returnFile();
			}).catch(err => {
				reject(err);
			});
		};
		(url.startsWith('https') ? https : http).get(url, {
			'headers': {
				'User-Agent': 'pi-connect-maker/0.0 (https://github.com/krawthekrow/pi-connect-maker)'
			}
		}, resp => {
			const data = [];
			resp.on('data', (chunk) => {
				data.push(chunk);
			}).on('end', () => {
				resizeAndReturn(Buffer.concat(data), resp.headers['content-type']);
			}).on('error', (err) => {
				reject(`failed to download image from ${url} with error "${err}"`);
			});
		});
	});
}

function getLocalImage(url) {
	return new Promise((resolve, reject) => {
		let data;
		try {
			data = fs.readFileSync(url);
		} catch (err) {
			reject(`failed to read image from ${url} with error "${err}"`);
			return;
		}
		lazyLoadSharp()(Buffer.from(data))
		.resize(256, 256, {
			fit: 'inside'
		}).toBuffer().then((data) => {
			resolve('data:image/png;base64,' + data.toString('base64'));
		}).catch(err => {
			reject(err);
		});
	});
}

function getAudio(url, start, duration) {
	return new Promise((resolve, reject) => {
		const hash = start.toString() + '-' + duration.toString() + '-' +
			url.replace(/\//g, '-');
		const filepath = path.join(cacheDir, `${hash}.mp3`);
		function returnFile() {
			const res = 'data:audio/mp3;base64,' +
				Buffer.from(fs.readFileSync(filepath))
				.toString('base64');
			resolve(res);
		}
		if (fs.existsSync(filepath)) {
			console.log(`[audio] using cached copy of ${url}: ${filepath}`);
			returnFile();
			return;
		}
		console.log(`[audio] downloading from ${url}`);
		new lazyLoadFfmpeg()(lazyLoadYtdl()(url, {
			filter: (format) => {
				return format.hasAudio;
			},
		}))
		.setStartTime(start).setDuration(duration)
		.on('error', (err) => {
			reject(err);
		})
		.on('end', () => {
			returnFile();
		})
		.saveToFile(filepath);
	});
}

function getLocalAudio(url, start, duration) {
	return new Promise((resolve, reject) => {
		const hash = start.toString() + '-' + duration.toString() + '-' +
			url.replace(/\//g, '-');
		const filepath = path.join(cacheDir, `${hash}.mp3`);
		function returnFile() {
			const res = 'data:audio/mp3;base64,' +
				Buffer.from(fs.readFileSync(filepath))
				.toString('base64');
			resolve(res);
		}
		console.log(`[audio] processing ${url}`);
		new lazyLoadFfmpeg()(url)
		.setStartTime(start).setDuration(duration)
		.on('end', () => {
			returnFile();
		})
		.on('error', (err) => {
			reject(err);
		})
		.saveToFile(filepath);
	});
}

function parseTextClue(line) {
	return line.startsWith('`') ? line.slice(1) : line.trim();
}

async function parseMultimediaClue(lineno, line) {
	if (line.startsWith('`'))
		return {
			text: line.slice(1)
		};

	const isRemoteAudio =
		line.startsWith('https://www.youtube.com/');
	const isLocalAudio = line.startsWith('audio/');
	function throwError(err) {
		throw new Error(`Error at ${IN_FILE} line ${lineno+1}: ${err}`);
	}
	if (isRemoteAudio || isLocalAudio) {
		const parts = line.trim().split(' ');
		const duration =
			(parts.length >= 3) ? parseInt(parts[2]) : 40;
		const start =
			(parts.length >= 2) ? parseInt(parts[1]) : 0;
		if (isNaN(start))
			throwError(`audio start offset should be an integer`);
		if (isNaN(duration))
			throwError(`audio duration should be an integer`);
		let url;
		try {
			url = await (isRemoteAudio
				? getAudio(parts[0], start, duration)
				: getLocalAudio(parts[0], start, duration));
		} catch (err) {
			throwError(err);
		}
		return {
			audio: url
		};
	}
	else if (line.startsWith('https://') || line.startsWith('http://')) {
		let url;
		try {
			url = await getImage(line.trim());
		} catch (err) {
			throwError(err);
		}
		return {
			image: url
		};
	}
	else if (line.startsWith('images/')) {
		let url;
		try {
			url = await getLocalImage(line.trim());
		} catch (err) {
			throwError(err);
		}
		return {
			image: url
		};
	}
	else if (line.startsWith('__html:')) {
		return {
			html: line.slice('__html:'.length).trim(),
		};
	}
	else {
		return {
			text: parseTextClue(line)
		};
	}
}

async function parseFile() {
	src = fs.readFileSync(IN_FILE, 'utf-8').split('\n');
	let stage = 'start';
	let index = -1, subindex = 3;
	let substage = -1;
	let lineno = 0;
	function throwError(err) {
		throw new Error(`Error at ${IN_FILE} line ${lineno+1}: ${err}`);
	}
	function checkEndPuzzle() {
		if (substage != -1)
			throwError(`incomplete clue, did you forget to provide a solution?`);
		if (subindex != 3)
			throwError(`incorrect number of clues in previous puzzle, expected 4, got ${subindex + 1}`);
	}
	for (; lineno < src.length; lineno++) {
		if (src[lineno].startsWith('#'))
			continue;
		if (src[lineno].trim() == '')
			continue;
		if (src[lineno].startsWith('!')) {
			const cmd = src[lineno].slice(1).trim();
			const spaceIndex = cmd.indexOf(' ');
			const opcode = (spaceIndex == -1) ? cmd : cmd.slice(0, spaceIndex);
			const params = (spaceIndex == -1) ? '' : cmd.slice(spaceIndex + 1);

			// special opcodes
			const checkAtStart = () => {
				if (stage != 'start')
					throwError(`customization commands should be placed at the beginning of the file`);
			};
			const checkNoParams = () => {
				if (params != '')
					throwError(`no params expected after ${opcode}`);
			};
			if (opcode == 'wall_life_token') {
				checkAtStart();
				const token = await parseMultimediaClue(lineno, params);
				if ('audio' in token)
					throwError(`audio can't be used as a life token`);
				if ('wallLifeToken' in gameData.meta)
					throwError(`custom wall life token already defined`);
				gameData.meta.wallLifeToken = token;
				continue;
			} else if (opcode == 'disable_shuffle_connections') {
				checkAtStart();
				checkNoParams();
				gameData.meta.disableShuffleConnections = true;
				continue;
			} else if (opcode == 'disable_shuffle_sequences') {
				checkAtStart();
				checkNoParams();
				gameData.meta.disableShuffleSequences = true;
				continue;
			} else if (opcode == 'disable_shuffle_walls') {
				checkAtStart();
				checkNoParams();
				gameData.meta.disableShuffleWalls = true;
				continue;
			} else if (opcode == 'connections_time_limit') {
				checkAtStart();
				gameData.meta.connectionsTimeLimit = Number(params) * 1000;
				if (isNaN(gameData.meta.connectionsTimeLimit)) {
					throw new Error("unable to parse connections time limit");
				}
				continue;
			} else if (opcode == 'sequences_time_limit') {
				checkAtStart();
				gameData.meta.sequencesTimeLimit = Number(params) * 1000;
				if (isNaN(gameData.meta.sequencesTimeLimit)) {
					throw new Error("unable to parse connections time limit");
				}
				continue;
			} else if (opcode == 'walls_time_limit') {
				checkAtStart();
				gameData.meta.wallsTimeLimit = Number(params) * 1000;
				if (isNaN(gameData.meta.wallsTimeLimit)) {
					throw new Error("unable to parse connections time limit");
				}
				continue;
			} else if (opcode == 'vowels_time_limit') {
				checkAtStart();
				gameData.meta.vowelsTimeLimit = Number(params) * 1000;
				if (isNaN(gameData.meta.vowelsTimeLimit)) {
					throw new Error("unable to parse connections time limit");
				}
				continue;
			} else if (opcode == 'connections_count') {
				checkAtStart();
				gameData.meta.connectionsCount = Number(params);
				if (isNaN(gameData.meta.connectionsCount)) {
					throw new Error("unable to parse connections count");
				}
				continue;
			} else if (opcode == 'teams') {
				checkAtStart();
				gameData.meta.teams = Number(params);
				if (isNaN(gameData.meta.teams) || gameData.meta.teams < 1 || gameData.meta.teams > 2) {
					throw new Error("teams must be 1 or 2");
				}
				continue;
			} else if (opcode == 'stages') {
				checkAtStart();
				gameData.meta.stages = params.split(',').map((x) => x.trim()).filter((x) => x != '');
				if (gameData.meta.stages.length == 0) {
					throw new Error("stages needs a comma-separated list, e.g. !stages wall,vowels");
				}
				continue;
			} else if (opcode == 'skill') {
				checkAtStart();
				gameData.meta.skill = String(params).trim().toLowerCase();
				if (!['easy', 'standard', 'hard'].includes(gameData.meta.skill)) {
					throw new Error("skill must be easy, standard or hard");
				}
				// The level carries its own clock, so a pinned number would quietly
				// defeat the choice.
				delete gameData.meta.wallsTimeLimit;
				continue;
			} else if (opcode == 'walls_count') {
				checkAtStart();
				gameData.meta.wallsCount = Number(params);
				if (isNaN(gameData.meta.wallsCount)) {
					throw new Error("unable to parse walls count");
				}
				if (gameData.meta.wallsCount % 4 != 0) {
					throw new Error("walls count must be a multiple of 4 (4 groups per wall)");
				}
				continue;
			} else if (opcode == 'sequences_count') {
				checkAtStart();
				gameData.meta.sequencesCount = Number(params);
				if (isNaN(gameData.meta.sequencesCount)) {
					throw new Error("unable to parse sequences count");
				}
				continue;
			}

			checkEndPuzzle();
			if (stage == 'start') {
				if (cmd != 'connections')
					throwError(`expected either a customization command or !connections`);
				if (index != -1)
					throwError(`wrong puzzle index`);
				stage = 'connections';
			} else if (stage == 'connections') {
				if (cmd != 'sequences')
					throwError(`connections stage should be followed by sequences`);
				let expectedPuzzles = (gameData.meta.connectionsCount != undefined ? gameData.meta.connectionsCount : 6);
				if (index != expectedPuzzles - 1)
					throwError(`too few puzzles in connections stage, expected ${expectedPuzzles}, got ${index+1}`);
				stage = 'sequences';
			} else if (stage == 'sequences') {
				if (cmd != 'walls')
					throwError(`sequences stage should be followed by walls`);
				let expectedPuzzles = (gameData.meta.sequencesCount != undefined ? gameData.meta.sequencesCount : 6);
				if (index != expectedPuzzles - 1)
					throwError(`too few puzzles in sequences stage, expected ${expectedPuzzles}, got ${index+1}`);
				stage = 'walls';
			} else if (stage == 'walls') {
				if (cmd != 'vowels')
					throwError(`walls stage should be followed by vowels`);
				const expectedGroups = (gameData.meta.wallsCount != undefined ? gameData.meta.wallsCount : 8);
				if (index != expectedGroups - 1)
					throwError(`too few groups in the walls stage, expected ${expectedGroups}, got ${index+1}`);
				stage = 'vowels';
			} else if (stage == 'vowels')
				throwError(`nothing should come after vowels stage`);
			else
				throwError(`unrecognized stage ${stage}`);
			subindex = 3;
			index = -1;
			continue;
		}
		if (stage == 'start')
			throwError(`file should start with "!connections" to denote start of connections section`);
		if (src[lineno].startsWith('-')) {
			const desc = src[lineno].slice(1).trim();
			checkEndPuzzle();
			if (stage == 'connections' || stage == 'sequences')
				gameData[stage].push({
					solution: desc,
					data: []
				});
			else if (stage == 'walls') {
				if (index == -1 || index == 3)
					gameData.walls.push({
						groups: [{
							solution: desc,
							data: []
						}]
					});
				else
					gameData.walls[Math.floor(index / 4)].groups.push({
						solution: desc,
						data: []
					});
			} else if (stage == 'vowels') {
				gameData.vowels.push({
					desc: desc,
					data: []
				});
			} else
				throwError(`unexpected puzzle at stage ${stage}, subindex ${subindex}, substage ${substage}`);
			subindex = -1;
			index++;
			if (stage == 'connections' || stage == 'sequences') {
				let expectedPuzzles = 6;
				if (stage == 'connections' && gameData.meta.connectionsCount != undefined) {
					expectedPuzzles = gameData.meta.connectionsCount;
				} else if (stage == 'sequences' && gameData.meta.sequencesCount != undefined) {
					expectedPuzzles = gameData.meta.sequencesCount;
				}
				if (index >= expectedPuzzles) {
					throwError(`too many puzzles in ${stage} stage, expected ${expectedPuzzles}`);
				}
			}
			if (stage == 'walls') {
				const expectedGroups = (gameData.meta.wallsCount != undefined ? gameData.meta.wallsCount : 8);
				if (index >= expectedGroups)
					throwError(`too many groups in walls stage, expected ${expectedGroups}`);
			}
			continue;
		}
		if (index == -1)
			throwError(`puzzle should start with a solution or category (line beginning with a dash)`);

		// once a clue has a text/html element, it is considered
		// complete and we can proceed to the next clue
		const isClueComplete = (clue) => {
			return 'text' in clue || 'html' in clue;
		};

		if (stage == 'connections' || stage == 'sequences') {
			if (substage == -1) {
				subindex++;
				const clue = await parseMultimediaClue(lineno, src[lineno]);
				gameData[stage][index].data.push(clue);
				substage = isClueComplete(clue) ? -1 : 0;
			}
			else {
				const clue = await parseMultimediaClue(lineno, src[lineno]);
				if (!isClueComplete(clue))
					throwError(`incomplete clue, did you forget to provide a solution?`);
				gameData[stage][index].data[subindex].text = clue.text;
				substage = -1;
			}
		}
		else if (stage == 'walls') {
			subindex++;
			const clue = await parseMultimediaClue(lineno, src[lineno]);
			if ('audio' in clue)
				throwError(`audio not supported in walls`);
			gameData.walls[Math.floor(index / 4)].groups[index % 4].data.push(
				clue
			);
		}
		else if (stage == 'vowels') {
			if (substage == -1) {
				subindex++;
				if (src[lineno].startsWith('=')) {
					gameData.vowels[index].data.push({
						clue: parseTextClue(src[lineno].slice(1))
					});
					substage = 0;
				}
				else {
					gameData.vowels[index].data.push({
						solution: parseTextClue(src[lineno])
					});
				}
			}
			else {
				gameData.vowels[index].data[subindex].solution =
					parseTextClue(src[lineno]);
				substage = -1;
			}
		}
		else
			throwError(`unknown stage ${stage}`);
	}
	checkEndPuzzle();
	const jsonData = JSON.stringify(gameData);
	if (WRITE_DIRECT)
		fs.writeFileSync('../pi-connect/src/js/test.js', 'export default ' + jsonData);
	writeGame(gameData, OUT_FILE);
}
// ---------------------------------------------------------------------------
// Command line
//   node index.js                       read in.txt,  write out.json
//   node index.js --in spec.txt         read spec.txt, write out.json
//   node index.js --out game.json       choose the output file
//   node index.js --from-json spec.json read a JSON spec instead of in.txt
// ---------------------------------------------------------------------------
const ARGV = process.argv.slice(2);
function argValue(flag) {
	const i = ARGV.indexOf(flag);
	return (i >= 0 && i + 1 < ARGV.length) ? ARGV[i + 1] : null;
}
const IN_FILE = argValue('--in') || 'in.txt';
const OUT_FILE = argValue('--out') || 'out.json';
const FROM_JSON = argValue('--from-json') || argValue('--json');

function writeGame(data, outFile) {
	fs.writeFileSync(outFile, JSON.stringify(data));
	checkCounts(data, outFile);
}

function checkCounts(data, outFile) {
	const bits = [];
	for (const [name, key] of [
		['connection', 'connections'], ['sequence', 'sequences'],
		['wall', 'walls'], ['vowel', 'vowels'],
	]) {
		const n = data[key].length;
		bits.push(`${n} ${name}${n === 1 ? '' : 's'}`);
	}
	console.log(`wrote ${outFile}: ${bits.join(', ')}`);
}

// Resolve one clue from a JSON spec into the app's clue object.
async function resolveJsonClue(clue) {
	if (typeof clue === 'string')
		return { text: clue };
	if (clue && typeof clue === 'object') {
		if (clue.audio != null) {
			const start = Number(clue.start || 0);
			const duration = Number(clue.duration || 40);
			const isRemote = /^https?:\/\//.test(String(clue.audio));
			return { audio: await (isRemote
				? getAudio(clue.audio, start, duration)
				: getLocalAudio(clue.audio, start, duration)) };
		}
		if (clue.image != null) {
			const isRemote = /^https?:\/\//.test(String(clue.image));
			return { image: await (isRemote
				? getImage(clue.image)
				: getLocalImage(clue.image)) };
		}
		if (clue.html != null)
			return { html: String(clue.html) };
		if (clue.text != null)
			return { text: String(clue.text) };
	}
	throw new Error(`unrecognised clue: ${JSON.stringify(clue)}`);
}

// Build a game from a JSON spec. Clues may be plain strings or objects with
// text / image / audio / html. Vowels may carry a custom "clue" (used
// verbatim) or just a "solution" (devowelised in the browser).
async function buildFromJson(file, outFile) {
	const spec = JSON.parse(fs.readFileSync(file, 'utf-8'));
	const data = {
		meta: spec.meta || {},
		connections: [],
		sequences: [],
		walls: [],
		vowels: []
	};
	if (data.meta.skill != undefined) {
		const skill = String(data.meta.skill).trim().toLowerCase();
		if (!['easy', 'standard', 'hard'].includes(skill))
			throw new Error("meta.skill must be easy, standard or hard");
		data.meta.skill = skill;
		delete data.meta.wallsTimeLimit;
	}
	for (const stage of ['connections', 'sequences']) {
		for (const puzzle of (spec[stage] || [])) {
			if (!Array.isArray(puzzle.data) || puzzle.data.length !== 4)
				throw new Error(`${stage}: "${puzzle.solution}" needs exactly 4 clues`);
			data[stage].push({
				solution: String(puzzle.solution),
				data: await Promise.all(puzzle.data.map(resolveJsonClue))
			});
		}
	}
	for (const wall of (spec.walls || [])) {
		const groups = wall.groups || wall;
		if (!Array.isArray(groups) || groups.length !== 4)
			throw new Error('each wall needs exactly 4 groups');
		const outWall = { groups: [] };
		if (Array.isArray(wall.perm))
			outWall.perm = wall.perm;
		for (const group of groups) {
			if (!Array.isArray(group.data) || group.data.length !== 4)
				throw new Error(`wall group "${group.solution}" needs exactly 4 tiles`);
			outWall.groups.push({
				solution: String(group.solution),
				data: await Promise.all(group.data.map(resolveJsonClue))
			});
		}
		data.walls.push(outWall);
	}
	for (const cat of (spec.vowels || [])) {
		const items = cat.data || cat.items || [];
		data.vowels.push({
			desc: String(cat.desc || cat.category || ''),
			data: items.map((item) => {
				if (typeof item === 'string')
					return { solution: item };
				if (item.clue != null)
					return { clue: String(item.clue), solution: String(item.solution) };
				return { solution: String(item.solution) };
			})
		});
	}
	writeGame(data, outFile);
}

if (FROM_JSON) {
	buildFromJson(FROM_JSON, OUT_FILE).catch((err) => {
		console.error(err);
		console.error('\u001b[1m\u001b[31m' + err.message + '\x1b[0m');
		process.exitCode = 1;
	});
} else {
	parseFile().catch((err) => {
		console.error(err);
		console.error('\u001b[1m\u001b[31m' + err.message + '\x1b[0m');
		process.exitCode = 1;
	});
}
