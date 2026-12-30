(() => {
    'use strict';

    // Poloha pusy v profilovce (88×88 px), osa y odpovídá řezu v kubik.css
    const MOUTH_X = 58 / 88;
    const MOUTH_Y = 58 / 88;

    // Rozměry v pixelech obrázku ponožky
    const SOCK_W = 300;
    const SOCK_H = 543;
    const CELL = 15;
    const COLS = Math.ceil(SOCK_W / CELL);
    const ROWS = Math.ceil(SOCK_H / CELL);
    const REACH = 60;
    const BITE_RADIUS = 42;

    const CHEW_MS = 220;
    const NEW_SOCK_MS = 900;
    const EAT_SOUND_GAP_MS = 200;
    const LEFTOVER = 0.08;
    const MIN_VISIBLE = 30;

    // Šance na odmítnutí při každém novém přiložení ponožky k puse
    const REFUSE_CHANCE = 0.1;
    // Kolik ran je potřeba, losuje se při každém odmítnutí
    const MIN_HITS = 3;
    const MAX_HITS = 10;
    // Kratší přerušení kontaktu se nepočítá jako nový pokus
    const NEW_ATTEMPT_MS = 500;
    const NEW_NAH_MS = 150;

    const WHIP_POINTS = 20;
    const WHIP_HANDLE_POINTS = 3;
    const WHIP_TIP_POINTS = 7;
    const WHIP_STEP = 1 / 120;
    const WHIP_GRAVITY = 1400;
    const WHIP_HIT_SPEED = 500;
    const WHIP_COOLDOWN_MS = 250;

    const CRUMB_COLORS = ['#000', '#111', '#222', '#3a3a3a', '#fff', '#ddd'];

    const button = document.getElementById('feed-button');
    const scene = document.getElementById('scene');
    const head = document.getElementById('head');
    const headTop = head.querySelector('.head-top');
    const sock = document.getElementById('sock');
    const whip = document.getElementById('whip');
    const crumbsCanvas = document.getElementById('crumbs');
    const sockCtx = sock.getContext('2d');
    const crumbsCtx = crumbsCanvas.getContext('2d');
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

    // Co z ponožky zbývá. Vlastní mřížka, protože getImageData na file:// nefunguje.
    let cells = [];
    let offset = { x: 0, y: 0 };
    let drag = null;
    let crumbs = [];
    let chew = null;
    let chewEnd = 0;
    let lastFrame = 0;

    let refusing = false;
    let hitsLeft = 0;
    let touching = false;
    let lastTouch = -Infinity;

    // Bič je řetěz bodů, první z nich drží uživatel
    let rope = [];
    let grip = { x: 0, y: 0 };
    let whipDrag = null;
    let whipTime = 0;
    let whipArmed = true;
    let lastHit = -Infinity;

    const image = new Image();
    image.src = 'images/ponozka.jpg';

    const eatSound = new Audio('audio/eat.mp3');
    const burpSound = new Audio('audio/burp.mp3');
    const nahSounds = soundPool('audio/nah.mp3');
    const whipSounds = soundPool('audio/whip.mp3');
    let eatSoundTimer = 0;

    // Víc kopií téhož zvuku, aby se mohly přehrávat přes sebe
    function soundPool(src) {
        return Array.from({ length: 6 }, () => new Audio(src));
    }

    function playStacked(pool) {
        const sound = pool.shift();
        pool.push(sound);
        sound.currentTime = 0;
        play(sound);
    }

    function play(sound) {
        // Když prohlížeč zvuk nepovolí, hra běží dál potichu
        sound.play().catch(() => {});
    }

    function playEatSound(on) {
        clearTimeout(eatSoundTimer);
        if (on) play(eatSound);
        else eatSound.pause();
    }

    // Smyčka s mezerou, vestavěné loop ji neumí
    eatSound.addEventListener('ended', () => {
        if (document.hidden || !scene.classList.contains('eating')) return;
        eatSoundTimer = setTimeout(play, EAT_SOUND_GAP_MS, eatSound);
    });

    function random(min, max) {
        return min + Math.random() * (max - min);
    }

    // Jedno kousnutí: hlava škubne nahoru, náhodně se zkroutí a sklapne
    function startChew(now) {
        // Občas se zdráhá a kousnutí trvá déle
        const reluctance = Math.random() < 0.18 ? random(1.6, 2.2) : random(0.8, 1.3);
        const duration = CHEW_MS * reluctance;

        // Většinou jen trochu nakřivo, občas sebou hodí víc. Strana je pokaždé náhodná.
        const tilt = (Math.random() < 0.3 ? random(6, 10) : random(0, 4)) * (Math.random() < 0.5 ? -1 : 1);
        const lift = random(19, 27);
        const shift = random(-3, 3);
        const pose = (dx, dy, angle) => `translate(${dx}%, ${-dy}%) rotate(${angle}deg)`;

        if (chew) chew.cancel();
        chew = headTop.animate([
            { transform: pose(0, 0, 0) },
            { transform: pose(shift, lift, tilt), offset: random(0.25, 0.4) },
            { transform: pose(shift + random(-2, 2), lift - random(0, 3), tilt + random(-2, 2)), offset: random(0.5, 0.7) },
            { transform: pose(0, 0, 0) },
        ], { duration });
        chewEnd = now + duration;
    }

    function stopChew() {
        if (chew) chew.cancel();
        chew = null;
    }

    // Pohyb celé hlavy. Hýbou se půlky, ne #head, podle kterého se počítá poloha pusy.
    function moveHead(xs, duration) {
        const size = head.getBoundingClientRect().width;
        for (const half of head.children) {
            half.animate(xs.map(x => ({ transform: `translateX(${x * size}px)` })), { duration });
        }
    }

    // Nové přiložení ponožky k puse: Kubík může odmítnout
    function attempt() {
        if (!refusing && Math.random() < REFUSE_CHANCE) {
            refusing = true;
            hitsLeft = Math.floor(random(MIN_HITS, MAX_HITS + 1));
            button.classList.add('shout');
            if (whip.hidden) spawnWhip();
        }
        if (refusing) {
            playStacked(nahSounds);
            moveHead([0, -0.06, 0.06, -0.05, 0.05, 0], 450);
        }
    }

    function spawnWhip() {
        const rect = head.getBoundingClientRect();
        whip.hidden = false;
        moveGrip(rect.left + rect.width * 1.95, rect.top + 10);
        rope = Array.from({ length: WHIP_POINTS }, (_, i) => {
            const y = grip.y + i * whipSegment();
            return { x: grip.x, y, oldX: grip.x, oldY: y };
        });
    }

    function whipSegment() {
        return head.getBoundingClientRect().width * 1.25 / (WHIP_POINTS - 1);
    }

    function moveGrip(x, y) {
        grip = {
            x: Math.min(Math.max(x, 20), innerWidth - 20),
            y: Math.min(Math.max(y, 20), innerHeight - 40),
        };
        whip.style.transform = `translate(${grip.x}px, ${grip.y}px)`;
    }

    function updateWhip(dt, now) {
        if (whip.hidden) return;
        const segment = whipSegment();
        const target = head.getBoundingClientRect();
        whipTime += dt;
        const steps = Math.floor(whipTime / WHIP_STEP);
        whipTime -= steps * WHIP_STEP;
        const start = { x: rope[0].x, y: rope[0].y };

        for (let step = 1; step <= steps; step++) {
            for (const point of rope) {
                const vx = (point.x - point.oldX) * 0.99;
                const vy = (point.y - point.oldY) * 0.99;
                point.oldX = point.x;
                point.oldY = point.y;
                point.x += vx;
                point.y += vy + WHIP_GRAVITY * WHIP_STEP * WHIP_STEP;
            }
            for (let pass = 0; pass < 15; pass++) {
                rope[0].x = start.x + (grip.x - start.x) * step / steps;
                rope[0].y = start.y + (grip.y - start.y) * step / steps;
                for (let i = 1; i < rope.length; i++) {
                    const a = rope[i - 1];
                    const b = rope[i];
                    const dx = b.x - a.x;
                    const dy = b.y - a.y;
                    const length = Math.hypot(dx, dy) || 1;
                    const pull = (length - segment) / length / 2;
                    a.x += dx * pull;
                    a.y += dy * pull;
                    b.x -= dx * pull;
                    b.y -= dy * pull;
                }
            }
            rope[0].x = start.x + (grip.x - start.x) * step / steps;
            rope[0].y = start.y + (grip.y - start.y) * step / steps;
            checkHit(target, now);
        }
    }

    // Náraz = konec biče vletí dost rychle do hlavy. Další až poté, co ji zase opustí.
    function checkHit(target, now) {
        const inside = rope.slice(-WHIP_TIP_POINTS).filter(point =>
            point.x > target.left && point.x < target.right &&
            point.y > target.top && point.y < target.bottom);
        if (!inside.length) {
            whipArmed = true;
            return;
        }
        if (!whipArmed || now - lastHit < WHIP_COOLDOWN_MS) return;
        const fast = inside.find(point =>
            Math.hypot(point.x - point.oldX, point.y - point.oldY) / WHIP_STEP > WHIP_HIT_SPEED);
        if (!fast) return;

        whipArmed = false;
        lastHit = now;
        playStacked(whipSounds);
        const side = fast.x < fast.oldX ? -1 : 1;
        moveHead([0, side * 0.12, side * -0.04, 0], 220);

        if (refusing && --hitsLeft <= 0) {
            refusing = false;
            button.classList.remove('shout');
        }
    }

    function drawWhip() {
        if (whip.hidden) return;
        const ctx = crumbsCtx;
        ctx.lineCap = 'round';
        ctx.strokeStyle = '#3b2314';
        for (let i = WHIP_HANDLE_POINTS; i < rope.length; i++) {
            ctx.lineWidth = 6 - 4.5 * i / rope.length;
            ctx.beginPath();
            ctx.moveTo(rope[i - 1].x, rope[i - 1].y);
            ctx.lineTo(rope[i].x, rope[i].y);
            ctx.stroke();
        }
        ctx.strokeStyle = '#8b5a2b';
        ctx.lineWidth = 12;
        ctx.beginPath();
        ctx.moveTo(rope[0].x, rope[0].y);
        ctx.lineTo(rope[WHIP_HANDLE_POINTS].x, rope[WHIP_HANDLE_POINTS].y);
        ctx.stroke();
    }

    function newSock() {
        cells = [];
        for (let row = 0; row < ROWS; row++) {
            for (let col = 0; col < COLS; col++) {
                cells.push({ x: (col + 0.5) * CELL, y: (row + 0.5) * CELL });
            }
        }
        sockCtx.clearRect(0, 0, SOCK_W, SOCK_H);
        sockCtx.drawImage(image, 0, 0, SOCK_W, SOCK_H);
        moveSock(0, 0);
    }

    function moveSock(x, y) {
        offset = { x, y };
        sock.style.transform = `translate(${x}px, ${y}px)`;
    }

    // Kousek zbytku ponožky musí vždy zůstat v okně, aby šel chytit
    function keepSockVisible() {
        if (!cells.length) return;
        const rect = sock.getBoundingClientRect();
        const scale = rect.width / SOCK_W;
        let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
        for (const cell of cells) {
            left = Math.min(left, cell.x);
            right = Math.max(right, cell.x);
            top = Math.min(top, cell.y);
            bottom = Math.max(bottom, cell.y);
        }
        const shift = (start, end, size) => {
            if (end < MIN_VISIBLE) return MIN_VISIBLE - end;
            if (start > size - MIN_VISIBLE) return size - MIN_VISIBLE - start;
            return 0;
        };
        const dx = shift(rect.left + left * scale, rect.left + right * scale, innerWidth);
        const dy = shift(rect.top + top * scale, rect.top + bottom * scale, innerHeight);
        if (dx || dy) moveSock(offset.x + dx, offset.y + dy);
    }

    function mouthPosition() {
        const rect = head.getBoundingClientRect();
        return {
            x: rect.left + rect.width * MOUTH_X,
            y: rect.top + rect.height * MOUTH_Y,
        };
    }

    function cellsInMouth(mouth) {
        const rect = sock.getBoundingClientRect();
        const scale = rect.width / SOCK_W;
        const x = (mouth.x - rect.left) / scale;
        const y = (mouth.y - rect.top) / scale;
        return cells.filter(cell => Math.hypot(cell.x - x, cell.y - y) < REACH);
    }

    function bite(reachable, mouth) {
        const center = reachable[Math.floor(Math.random() * reachable.length)];

        sockCtx.save();
        sockCtx.globalCompositeOperation = 'destination-out';
        sockCtx.beginPath();
        const points = 14;
        for (let i = 0; i < points; i++) {
            const angle = (i / points) * Math.PI * 2;
            const radius = BITE_RADIUS * (i % 2 ? 1.2 : 0.95);
            sockCtx.lineTo(center.x + Math.cos(angle) * radius, center.y + Math.sin(angle) * radius);
        }
        sockCtx.fill();
        sockCtx.restore();

        cells = cells.filter(cell => {
            if (Math.hypot(cell.x - center.x, cell.y - center.y) > BITE_RADIUS) return true;
            // Smazat celou buňku, jinak by mezi kousnutími zůstávaly viset úlomky
            sockCtx.clearRect(cell.x - CELL / 2, cell.y - CELL / 2, CELL, CELL);
            return false;
        });
        spawnCrumbs(mouth, 10);

        if (cells.length < COLS * ROWS * LEFTOVER) finishSock(mouth);
    }

    function finishSock(mouth) {
        cells = [];
        drag = null;
        sock.classList.remove('dragging');
        sockCtx.clearRect(0, 0, SOCK_W, SOCK_H);
        spawnCrumbs(mouth, 30);
        playEatSound(false);
        play(burpSound);
        setTimeout(newSock, NEW_SOCK_MS);
    }

    function spawnCrumbs(mouth, count) {
        if (reducedMotion.matches) return;
        for (let i = 0; i < count; i++) {
            crumbs.push({
                x: mouth.x + (Math.random() - 0.5) * 30,
                y: mouth.y + (Math.random() - 0.5) * 10,
                vx: (Math.random() - 0.5) * 260,
                vy: -60 - Math.random() * 200,
                size: 4 + Math.floor(Math.random() * 3) * 2,
                life: 0.5 + Math.random() * 0.5,
                color: CRUMB_COLORS[Math.floor(Math.random() * CRUMB_COLORS.length)],
            });
        }
    }

    function drawCrumbs(dt) {
        crumbsCtx.clearRect(0, 0, crumbsCanvas.width, crumbsCanvas.height);
        for (const crumb of crumbs) {
            crumb.vy += 900 * dt;
            crumb.x += crumb.vx * dt;
            crumb.y += crumb.vy * dt;
            crumb.life -= dt;
            crumbsCtx.fillStyle = crumb.color;
            crumbsCtx.fillRect(Math.round(crumb.x), Math.round(crumb.y), crumb.size, crumb.size);
        }
        crumbs = crumbs.filter(crumb => crumb.life > 0);
    }

    function frame(now) {
        const dt = Math.min((now - lastFrame) / 1000, 0.05);
        lastFrame = now;

        const mouth = mouthPosition();
        const reachable = cellsInMouth(mouth);
        const inMouth = reachable.length > 0;
        if (inMouth && !touching && now - lastTouch > (refusing ? NEW_NAH_MS : NEW_ATTEMPT_MS)) attempt();
        touching = inMouth;
        if (inMouth) lastTouch = now;

        const eating = inMouth && !refusing;
        if (eating !== scene.classList.contains('eating')) {
            scene.classList.toggle('eating', eating);
            if (eating) startChew(now);
            else stopChew();
            playEatSound(eating);
        }
        if (eating && now >= chewEnd) {
            bite(reachable, mouth);
            if (cells.length) startChew(now);
        }

        updateWhip(dt, now);
        drawCrumbs(dt);
        drawWhip();
        requestAnimationFrame(frame);
    }

    function resize() {
        crumbsCanvas.width = innerWidth;
        crumbsCanvas.height = innerHeight;
        keepSockVisible();
        if (!whip.hidden) moveGrip(grip.x, grip.y);
    }

    whip.addEventListener('pointerdown', event => {
        if (whipDrag || event.button !== 0) return;
        event.preventDefault();
        whip.setPointerCapture(event.pointerId);
        whip.classList.add('dragging');
        whipDrag = {
            id: event.pointerId,
            x: event.clientX - grip.x,
            y: event.clientY - grip.y,
        };
    });

    whip.addEventListener('pointermove', event => {
        if (!whipDrag || event.pointerId !== whipDrag.id) return;
        moveGrip(event.clientX - whipDrag.x, event.clientY - whipDrag.y);
    });

    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        whip.addEventListener(type, event => {
            if (!whipDrag || event.pointerId !== whipDrag.id) return;
            whipDrag = null;
            whip.classList.remove('dragging');
        });
    }

    sock.addEventListener('pointerdown', event => {
        if (drag || !cells.length || event.button !== 0) return;
        event.preventDefault();
        sock.setPointerCapture(event.pointerId);
        sock.classList.add('dragging');
        drag = {
            id: event.pointerId,
            x: event.clientX - offset.x,
            y: event.clientY - offset.y,
        };
    });

    sock.addEventListener('pointermove', event => {
        if (!drag || event.pointerId !== drag.id) return;
        moveSock(event.clientX - drag.x, event.clientY - drag.y);
        keepSockVisible();
    });

    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        sock.addEventListener(type, event => {
            if (!drag || event.pointerId !== drag.id) return;
            drag = null;
            sock.classList.remove('dragging');
            keepSockVisible();
        });
    }

    // Na skryté kartě se hra zastaví, zvuk by ale hrál dál
    document.addEventListener('visibilitychange', () => {
        playEatSound(!document.hidden && scene.classList.contains('eating'));
    });

    button.addEventListener('click', () => {
        // Text zůstává na obrazovce, hra se ale spouští jen jednou
        if (!scene.hidden) return;
        // Mobilní prohlížeče chtějí zvuky načíst přímo při kliknutí
        for (const sound of [eatSound, burpSound, ...nahSounds, ...whipSounds]) sound.load();
        scene.hidden = false;
        resize();
        addEventListener('resize', resize);
        if (image.complete) newSock();
        else image.addEventListener('load', newSock, { once: true });
        requestAnimationFrame(frame);
    });
})();
