document.addEventListener('DOMContentLoaded', () => {
    const gameBoard = document.getElementById('game-board');
    const resetButton = document.getElementById('reset-button');
    const undoButton = document.getElementById('undo-button');
    const retryButton = document.getElementById('retry-button');
    const moveCountEl = document.getElementById('move-count');
    const goalCountEl = document.getElementById('goal-count');
    const toastEl = document.getElementById('toast');
    const winOverlay = document.getElementById('win-overlay');
    const winSub = document.getElementById('win-sub');

    const TILE = { FLOOR: 0, WALL: 1, PLAYER: 2, BOX: 3, GOAL: 4, BOX_ON_GOAL: 5, PLAYER_ON_GOAL: 6 };
    const WIDTH = 10, HEIGHT = 8, NUM_BOXES = 3;

    let level, originalLevel, initialLevel, playerPos, initialPlayerPos;
    let history = [];
    let moveCount = 0;
    let cleared = false;
    let toastTimer = null;

    // --- ステージ生成 ---
    // ゴールに箱を置いた状態から「引く」操作をランダムに繰り返す逆再生方式。
    // 逆向きにたどれば必ず解けるので、全探索で解けるか調べる必要がなく一瞬で生成できる。
    function shuffle(arr) {
        for (let i = arr.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return arr;
    }

    function generateLevel() {
        for (let attempt = 0; attempt < 800; attempt++) {
            const minDist = attempt < 300 ? 7 : 4; // 見つからなければ条件を緩める
            const walls = new Set();
            const floors = [];
            for (let y = 0; y < HEIGHT; y++) {
                for (let x = 0; x < WIDTH; x++) {
                    if (x === 0 || y === 0 || x === WIDTH - 1 || y === HEIGHT - 1 || Math.random() < 0.28) {
                        walls.add(y * WIDTH + x);
                    } else {
                        floors.push(y * WIDTH + x);
                    }
                }
            }
            if (floors.length < 22) continue;

            // 床がすべてつながっているか確認（孤立した部屋を作らない）
            const floorSet = new Set(floors);
            const seen = new Set([floors[0]]);
            const queue = [floors[0]];
            while (queue.length) {
                const c = queue.pop(), cx = c % WIDTH, cy = (c / WIDTH) | 0;
                for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                    const n = (cy + dy) * WIDTH + cx + dx;
                    if (floorSet.has(n) && !seen.has(n)) { seen.add(n); queue.push(n); }
                }
            }
            if (seen.size !== floors.length) continue;

            const spots = shuffle(floors.slice());
            const goals = spots.slice(0, NUM_BOXES);
            const boxes = goals.slice();
            let player = spots[NUM_BOXES];
            let pulls = 0;

            const metrics = () => {
                const offGoal = boxes.filter(b => !goals.includes(b)).length;
                const dist = boxes.reduce((sum, b) => sum + Math.min(...goals.map(g =>
                    Math.abs(b % WIDTH - g % WIDTH) + Math.abs(((b / WIDTH) | 0) - ((g / WIDTH) | 0)))), 0);
                return { offGoal, dist };
            };

            for (let step = 0; step < 600; step++) {
                const m = metrics();
                if (pulls >= 16 && m.offGoal >= NUM_BOXES && m.dist >= minDist) break;
                const px = player % WIDTH, py = (player / WIDTH) | 0;
                const dirs = shuffle([[1, 0], [-1, 0], [0, 1], [0, -1]]);
                let acted = false;
                if (Math.random() < 0.75) {
                    // 箱を引く（押す操作の逆）
                    for (const [dx, dy] of dirs) {
                        const bi = boxes.indexOf((py + dy) * WIDTH + px + dx);
                        const tx = px - dx, ty = py - dy;
                        if (bi >= 0 && tx >= 0 && ty >= 0 && tx < WIDTH && ty < HEIGHT &&
                            !walls.has(ty * WIDTH + tx) && !boxes.includes(ty * WIDTH + tx)) {
                            boxes[bi] = player;
                            player = ty * WIDTH + tx;
                            pulls++;
                            acted = true;
                            break;
                        }
                    }
                }
                if (!acted) {
                    for (const [dx, dy] of dirs) {
                        const nx = px + dx, ny = py + dy, n = ny * WIDTH + nx;
                        if (nx >= 0 && ny >= 0 && nx < WIDTH && ny < HEIGHT && !walls.has(n) && !boxes.includes(n)) {
                            player = n;
                            acted = true;
                            break;
                        }
                    }
                }
                if (!acted) break;
            }

            const m = metrics();
            if (pulls < 16 || m.offGoal < NUM_BOXES || m.dist < minDist) continue;

            const newLevel = [];
            const newOriginal = [];
            for (let y = 0; y < HEIGHT; y++) {
                const row = [], orow = [];
                for (let x = 0; x < WIDTH; x++) {
                    const t = walls.has(y * WIDTH + x) ? TILE.WALL : TILE.FLOOR;
                    row.push(t);
                    orow.push(t);
                }
                newLevel.push(row);
                newOriginal.push(orow);
            }
            for (const g of goals) {
                newOriginal[(g / WIDTH) | 0][g % WIDTH] = TILE.GOAL;
                newLevel[(g / WIDTH) | 0][g % WIDTH] = TILE.GOAL;
            }
            for (const b of boxes) newLevel[(b / WIDTH) | 0][b % WIDTH] = TILE.BOX;
            newLevel[(player / WIDTH) | 0][player % WIDTH] = TILE.PLAYER;
            return {
                level: newLevel,
                originalLevel: newOriginal,
                playerPos: { x: player % WIDTH, y: (player / WIDTH) | 0 }
            };
        }
        return null;
    }

    // --- 描画 ---
    function drawBoard() {
        gameBoard.innerHTML = '';
        gameBoard.style.gridTemplateColumns = `repeat(${WIDTH}, var(--cell))`;
        let onGoal = 0;
        level.forEach((row, y) => {
            row.forEach((tile, x) => {
                const cell = document.createElement('div');
                const alt = (x + y) % 2 === 1 ? ' alt' : '';
                const isGoal = originalLevel[y][x] === TILE.GOAL;
                if (tile === TILE.WALL) cell.className = 'cell wall';
                else if (tile === TILE.BOX && isGoal) { cell.className = 'cell box-on-goal'; onGoal++; }
                else if (tile === TILE.BOX) cell.className = 'cell box';
                else if (tile === TILE.PLAYER) cell.className = 'cell player' + (isGoal ? ' on-goal' : '');
                else if (isGoal) cell.className = 'cell goal' + alt;
                else cell.className = 'cell floor' + alt;
                gameBoard.appendChild(cell);
            });
        });
        moveCountEl.textContent = moveCount;
        goalCountEl.textContent = `${onGoal} / ${NUM_BOXES}`;
        undoButton.disabled = history.length === 0 || cleared;
    }

    function showToast(message) {
        toastEl.textContent = message;
        toastEl.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
    }

    // 箱がゴールでない角にはまったら知らせる（その箱はもう動かせない）
    function checkDeadlock() {
        for (let y = 0; y < HEIGHT; y++) {
            for (let x = 0; x < WIDTH; x++) {
                if (level[y][x] !== TILE.BOX || originalLevel[y][x] === TILE.GOAL) continue;
                const vertical = level[y - 1][x] === TILE.WALL || level[y + 1][x] === TILE.WALL;
                const horizontal = level[y][x - 1] === TILE.WALL || level[y][x + 1] === TILE.WALL;
                if (vertical && horizontal) {
                    showToast('箱が角にはまっちゃった…「元に戻す」か「やり直す」を使ってね');
                    return;
                }
            }
        }
    }

    function checkWin() {
        for (let y = 0; y < HEIGHT; y++) {
            for (let x = 0; x < WIDTH; x++) {
                if (originalLevel[y][x] === TILE.GOAL && level[y][x] !== TILE.BOX) return;
            }
        }
        cleared = true;
        drawBoard();
        const messages = ['ぜんぶ運べたよ。お見事！', 'ぴったり収まったね！', '荷押し名人だ！'];
        winSub.textContent = `${moveCount}歩でクリア。${messages[Math.floor(Math.random() * messages.length)]}`;
        setTimeout(() => { winOverlay.hidden = false; }, 350);
    }

    // --- 操作 ---
    function movePlayer(dx, dy) {
        if (cleared || !level) return;
        const nx = playerPos.x + dx, ny = playerPos.y + dy;
        const nextTile = level[ny][nx];
        if (nextTile === TILE.WALL) return;

        let boxRecord = null;
        if (nextTile === TILE.BOX) {
            const ax = nx + dx, ay = ny + dy;
            if (level[ay][ax] === TILE.WALL || level[ay][ax] === TILE.BOX) return;
            level[ay][ax] = TILE.BOX;
            boxRecord = { from: { x: nx, y: ny }, to: { x: ax, y: ay } };
        }

        history.push({ player: { ...playerPos }, box: boxRecord });
        level[playerPos.y][playerPos.x] = TILE.FLOOR;
        level[ny][nx] = TILE.PLAYER;
        playerPos = { x: nx, y: ny };
        moveCount++;
        drawBoard();
        checkWin();
        if (!cleared && boxRecord) checkDeadlock();
    }

    function undo() {
        if (cleared || history.length === 0) return;
        const rec = history.pop();
        level[playerPos.y][playerPos.x] = TILE.FLOOR;
        if (rec.box) {
            level[rec.box.to.y][rec.box.to.x] = TILE.FLOOR;
            level[rec.box.from.y][rec.box.from.x] = TILE.BOX;
        }
        playerPos = rec.player;
        level[playerPos.y][playerPos.x] = TILE.PLAYER;
        moveCount = Math.max(0, moveCount - 1);
        drawBoard();
    }

    function startNewGame() {
        const generated = generateLevel();
        if (!generated) {
            showToast('盤面を作れませんでした。もう一度押してね');
            return;
        }
        level = generated.level;
        originalLevel = generated.originalLevel;
        initialLevel = level.map(row => row.slice());
        playerPos = { ...generated.playerPos };
        initialPlayerPos = { ...generated.playerPos };
        history = [];
        moveCount = 0;
        cleared = false;
        winOverlay.hidden = true;
        drawBoard();
    }

    function retry() {
        level = initialLevel.map(row => row.slice());
        playerPos = { ...initialPlayerPos };
        history = [];
        moveCount = 0;
        cleared = false;
        winOverlay.hidden = true;
        drawBoard();
    }

    resetButton.addEventListener('click', startNewGame);
    retryButton.addEventListener('click', retry);
    undoButton.addEventListener('click', undo);
    document.getElementById('next-button').addEventListener('click', startNewGame);
    document.getElementById('again-button').addEventListener('click', retry);

    document.addEventListener('keydown', (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const key = e.key.toLowerCase();
        const moves = {
            arrowup: [0, -1], w: [0, -1],
            arrowdown: [0, 1], s: [0, 1],
            arrowleft: [-1, 0], a: [-1, 0],
            arrowright: [1, 0], d: [1, 0]
        };
        if (moves[key]) {
            e.preventDefault();
            movePlayer(moves[key][0], moves[key][1]);
        } else if (key === 'z' || key === 'u') {
            undo();
        } else if (key === 'r') {
            retry();
        }
    });

    const touchMap = {
        'up-button': [0, -1],
        'down-button': [0, 1],
        'left-button': [-1, 0],
        'right-button': [1, 0]
    };
    for (const [id, [dx, dy]] of Object.entries(touchMap)) {
        document.getElementById(id).addEventListener('click', () => movePlayer(dx, dy));
    }

    // 盤面スワイプでも移動できる
    let swipeStart = null;
    gameBoard.addEventListener('touchstart', (e) => {
        const t = e.changedTouches[0];
        swipeStart = { x: t.clientX, y: t.clientY };
    }, { passive: true });
    gameBoard.addEventListener('touchend', (e) => {
        if (!swipeStart) return;
        const t = e.changedTouches[0];
        const dx = t.clientX - swipeStart.x, dy = t.clientY - swipeStart.y;
        swipeStart = null;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
        if (Math.abs(dx) > Math.abs(dy)) movePlayer(dx > 0 ? 1 : -1, 0);
        else movePlayer(0, dy > 0 ? 1 : -1);
    }, { passive: true });

    startNewGame();
});
