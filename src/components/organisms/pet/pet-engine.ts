/**
 * 桌面宠物运行时：渲染、物理引擎、交互状态机与侧栏行为。
 *
 * 视觉素材来自角色三视图与表情特写：站立使用全身图；被拎起、下落与落地恢复
 * 均使用统一画布（402x900）的分层立绘（头、躯干、双臂、双腿），关节支点固定，
 * 由骨架式动画分别驱动。表情特写裁剪为完整的透明头部（含头发，不含衣领），
 * 以眼睛中点为锚点整颗替换/覆盖头部，避免局部脸贴片错位与色差。
 * 默认待在页面左侧栏内观看，始终可见；闲置一段时间后会走到侧栏内缘
 * 探出半个身子张望用户，鼠标/键盘活动后回到侧栏内继续观看。
 * 物理部分不依赖任何第三方库：抓取点弹簧 + 角度弹簧负责提起与摆动，
 * 切片形变与二次运动负责衣物/裙摆的拖拽真实感，Verlet 链条绘制动态领结飘带。
 */
import armLeftUrl from "@assets/pet/body-grabbed-arm-left.webp?url";
import armRightUrl from "@assets/pet/body-grabbed-arm-right.webp?url";
import headUrl from "@assets/pet/body-grabbed-head.webp?url";
import legLeftUrl from "@assets/pet/body-grabbed-leg-left.webp?url";
import legRightUrl from "@assets/pet/body-grabbed-leg-right.webp?url";
import torsoUrl from "@assets/pet/body-grabbed-torso.webp?url";
import bodyNeutralUrl from "@assets/pet/body-neutral.webp?url";
import headAngryUrl from "@assets/pet/head-angry.webp?url";
import headCryUrl from "@assets/pet/head-cry.webp?url";
import headHappyUrl from "@assets/pet/head-happy.webp?url";
import headLoveUrl from "@assets/pet/head-love.webp?url";
import headSleepyUrl from "@assets/pet/head-sleepy.webp?url";

export interface PetEngineOptions {
	idleDelayMs: number;
	scale: number;
}

export interface PetEngine {
	destroy(): void;
}

type FaceKey = "angry" | "happy" | "love" | "panic" | "sleepy";
type Mode =
	| "watch"
	| "peek"
	| "hidePeek"
	| "runHome"
	| "grabbed"
	| "falling"
	| "stagger";
type Pose = "neutral" | "grabbed";

interface VerletPoint {
	x: number;
	y: number;
	px: number;
	py: number;
}

interface HeadMeta {
	/** 裁剪后的头部素材尺寸（源像素） */
	w: number;
	h: number;
	/** 双眼瞳孔中点相对裁剪图左上角的偏移（源像素） */
	ax: number;
	ay: number;
}

const SPRITE_HEIGHT = 270;
const NEUTRAL_RATIO = 286 / 900;
const GRABBED_RATIO = 402 / 900;
const GROUND_INSET = 10;
const HOVER_PAD = 26;
/** 被抓住瞬间的僵直时长（毫秒），期间保持惊讶基础表情。 */
const GRAB_STUN_MS = 200;
/** 落地后踉跄、喘气、整理衣服的总时长（秒）。 */
const STAGGER_DURATION = 1.5;
/** 回到侧栏后停顿多久再探头张望（毫秒）。 */
const PEEK_SETTLE_MS = 1700;
/** 表情切换时的轻微弹跳时长（秒）；始终不透明覆盖，避免双重脸闪烁。 */
const HEAD_POP_DURATION = 0.16;
/** 鼠标快速划过时，跑到屏幕左缘探出半个身子躲藏：停留/冷却时长（毫秒）。 */
const HIDE_PEEK_MS = 2300;
const HIDE_COOLDOWN_MS = 4600;
/** 触发“害羞躲藏”的鼠标速度阈值（像素/秒）与单次位移范围，过滤瞬移/抖动脉冲。 */
const HIDE_SWIPE_SPEED = 1200;

/**
 * 分层立绘的统一画布尺寸与关节支点（源坐标）。
 * 所有分层素材必须使用 402x900 同一透明画布，否则旋转时会出现关节错位。
 */
const LAYER_W = 402;
const LAYER_H = 900;
const JOINT = {
	neck: { x: 201, y: 278 },
	shoulderL: { x: 138, y: 335 },
	shoulderR: { x: 264, y: 335 },
	hipL: { x: 150, y: 585 },
	hipR: { x: 252, y: 585 },
} as const;

/** 垂臂站姿：分层手臂从抓取张开姿势下放后的角度。 */
const STAND_ARM = -0.46;
const STAND_LEG = 0.05;

/**
 * 头部替换锚点（来自实测瞳孔中点），统一按发幅宽度匹配原头尺寸：
 * - 站立图 body-neutral 源画布 286x900，眼睛中点 (137.5, 164)，整头宽度匹配 286；
 * - 分层抓取头部原始发幅 317px，眼睛中点 (200.7, 184.9)，整体缩至 286 以匹配
 *   站立姿态的头身比例（像素质心围绕颈关节缩放，衣领衔接不受影响）。
 */
const NEUTRAL_HEAD_ANCHOR = { x: 137.5, y: 164, width: 286 };
const GRABBED_HEAD_ANCHOR = { x: 200.7, y: 184.9, width: 317 };
const GRABBED_HEAD_SCALE = 286 / 317;
/** 分层头部缩小后头顶下降的比例，用于落地恢复回站立姿态时的平滑补高。 */
const LAYERED_HEIGHT_RATIO =
	(LAYER_H - JOINT.neck.y * (1 - GRABBED_HEAD_SCALE)) / LAYER_H;

const HEAD_META: Record<Exclude<FaceKey, "panic">, HeadMeta> = {
	angry: { w: 492, h: 427, ax: 247.2, ay: 271.9 },
	happy: { w: 506, h: 480, ax: 240.9, ay: 293.6 },
	love: { w: 489, h: 434, ax: 228.5, ay: 266.2 },
	sleepy: { w: 506, h: 438, ax: 247.3, ay: 299.5 },
};
const PANIC_META: HeadMeta = {
	w: 511,
	h: 466,
	ax: 254.8,
	ay: 273.6,
};

const IMAGE_URLS: Record<string, string> = {
	bodyNeutral: bodyNeutralUrl,
	torso: torsoUrl,
	head: headUrl,
	armLeft: armLeftUrl,
	armRight: armRightUrl,
	legLeft: legLeftUrl,
	legRight: legRightUrl,
	headAngry: headAngryUrl,
	headHappy: headHappyUrl,
	headLove: headLoveUrl,
	headPanic: headCryUrl,
	headSleepy: headSleepyUrl,
};
const HEAD_IMAGE_KEY: Record<FaceKey, string> = {
	angry: "headAngry",
	happy: "headHappy",
	love: "headLove",
	panic: "headPanic",
	sleepy: "headSleepy",
};
function headMeta(key: FaceKey): HeadMeta {
	return key === "panic" ? PANIC_META : HEAD_META[key];
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

export function createPetEngine(
	canvas: HTMLCanvasElement,
	options: PetEngineOptions,
): PetEngine {
	const rawContext = canvas.getContext("2d");
	if (!rawContext) {
		return { destroy() {} };
	}
	const ctx: CanvasRenderingContext2D = rawContext;

	const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
	let reducedMotion = reducedQuery.matches;
	let destroyed = false;
	let raf = 0;

	// ---------------------------------------------------------------- 状态
	let viewportW = 0;
	let viewportH = 0;
	let dpr = 1;
	let scaleFactor = 1;
	let H = SPRITE_HEIGHT;
	let Wn = H * NEUTRAL_RATIO;
	let Wg = H * GRABBED_RATIO;
	let groundY = 0;
	let standX = 0;
	let metricsReady = false;

	let mode: Mode = "watch";
	let lastActivity = performance.now();
	let sidebarHomeX = 0;
	let sidebarPeekX = 0;
	let peekReadyAt = 0;
	let nextHomeCheck = 0;
	let watchSettleStart = 0;
	let hideStart = 0;
	let hideUntil = 0;
	let hideCooldownUntil = 0;

	const body = {
		x: 0,
		y: 0,
		vx: 0,
		vy: 0,
		angle: 0,
		angVel: 0,
		pose: "neutral" as Pose,
		sag: 0,
		sagVel: 0,
		squash: 0,
		squashVel: 0,
	};

	const pointer = {
		x: -9999,
		y: -9999,
		lastX: -9999,
		lastY: -9999,
		lastT: 0,
		lastMoveT: 0,
		vx: 0,
		vy: 0,
		inside: false,
		down: false,
	};

	let appliedCursor = "";
	let nearPet = false;
	let hoverTime = 0;
	let patLoveUntil = 0;

	// 抓取状态
	let grabLocal = { x: 0, y: 0 };
	let grabStart = 0;
	let grabMoved = 0;
	let maxLift = 0;
	let angryShown = false;
	let angryUntil = 0;
	let shakeScore = 0;
	let lastDirX = 0;
	let lastShakeAt = 0;
	let suppressClickUntil = 0;
	let softLanding = false;

	// 悬空挣扎动画（分阶段、确定性相位驱动，不使用随机抖动）
	let struggle = 0;
	let strugglePhase = 0;
	let lookPhase = 0;
	let pantPhase = 0;
	let fallStart = 0;
	let headLag = 0;
	let headLagVel = 0;
	const limbVel = { armL: 0, armR: 0, legL: 0, legR: 0 };
	const anim = {
		stun: 0,
		armL: STAND_ARM,
		armR: -STAND_ARM,
		legL: STAND_LEG,
		legR: -STAND_LEG,
		legLiftL: 0,
		legLiftR: 0,
		headAngle: 0,
		headX: 0,
		headY: 0,
		breath: 0,
		yJiggle: 0,
		struggle: 0,
	};

	// 落地踉跄状态
	let staggerStart = 0;
	let staggerEntryAngle = 0;

	// 奔跑 / 探头状态
	let runPhase = 0;

	// 当前帧应当覆盖的表情头部（整颗不透明替换，不做半透明叠加，避免双重脸/闪烁）
	let exprKey: FaceKey | null = null;
	// 表情切换时的轻微弹跳过渡进度（0 → 1），仅缩放新头且不小于 1，不会露底
	let exprPopT = 1;

	// 领结飘带（Verlet）
	const ribbonChains: VerletPoint[][] = [];
	let ribbonActive = false;

	// 图片资源
	const images: Record<string, HTMLImageElement> = {};

	function isReady(key: string): HTMLImageElement | null {
		const img = images[key];
		return img?.complete && img.naturalWidth > 0 ? img : null;
	}

	for (const [key, src] of Object.entries(IMAGE_URLS)) {
		const img = new Image();
		img.decoding = "async";
		img.src = src;
		images[key] = img;
	}

	// ------------------------------------------------------------ 几何工具
	function neutralHalfW(): number {
		return Wn / 2;
	}

	function currentHalfW(): number {
		return (body.pose === "grabbed" ? Wg : Wn) / 2;
	}

	/** 侧栏内的观看位置 home 与探头位置 peek。 */
	function computeSidebarAnchors(): { home: number; peek: number } {
		const sidebar = document.querySelector<HTMLElement>("#sidebar");
		let home = Math.max(viewportW * 0.085, 64 * scaleFactor);
		let peek = -1;
		if (sidebar && viewportW >= 1024) {
			const rect = sidebar.getBoundingClientRect();
			// 桌面端左侧栏：观看落在列内，探头时靠到列右缘并探出半个身子
			if (
				rect.width > 100 &&
				rect.height > 60 &&
				rect.left < viewportW * 0.35 &&
				rect.width <= 420
			) {
				home = rect.left + rect.width * 0.5;
				peek = rect.right - Wn * 0.16;
			}
		}
		// 窄屏/无侧栏布局：从屏幕左缘探头张望
		if (peek < 0) peek = Wn * 0.42;
		return {
			home: clamp(home, Wn / 2 + 8, viewportW - Wn / 2 - 8),
			peek: clamp(peek, Wn * 0.25, viewportW - Wn / 2 - 4),
		};
	}

	function isPointerNear(px: number, py: number): boolean {
		if (!Number.isFinite(px) || !Number.isFinite(py)) return false;
		if (pointer.lastT === 0) return false;
		const cos = Math.cos(-body.angle);
		const sin = Math.sin(-body.angle);
		const dx = px - body.x;
		const dy = py - body.y;
		const lx = dx * cos - dy * sin;
		const ly = dx * sin + dy * cos;
		const hw = currentHalfW() + HOVER_PAD * scaleFactor;
		const hh = H / 2 + HOVER_PAD * 0.5 * scaleFactor;
		return Math.abs(lx) <= hw && Math.abs(ly) <= hh;
	}

	function canInteractWithPointer(): boolean {
		return (
			mode === "watch" ||
			mode === "peek" ||
			mode === "hidePeek" ||
			mode === "grabbed"
		);
	}

	/** 躲藏探头位置：贴着屏幕左缘，只探出右半身/半张脸偷看。 */
	function hidePeekX(): number {
		return Wn * 0.05;
	}

	/**
	 * 当前应覆盖在头部的表情：
	 * - 抓取僵直 0.2s：返回 null，保留抓取立绘本身的睁大眼惊讶表情
	 * - 挣扎：慌张；快速甩动触发愤怒
	 * - 松手下落 / 落地：委屈 → 疲惫 → 恢复平静
	 * - 侧栏观看/探头悬停：初期开心，持续悬停稳定为爱心
	 */
	function desiredFace(now: number): FaceKey | null {
		if (mode === "grabbed") {
			if (now - grabStart < GRAB_STUN_MS) return null;
			return now < angryUntil ? "angry" : "panic";
		}
		if (mode === "falling") {
			return softLanding ? "love" : "panic";
		}
		if (mode === "stagger") {
			const t = (now - staggerStart) / 1000;
			if (t < 0.52) return "panic";
			if (t < 1.12) return "sleepy";
			return null;
		}
		if (mode === "watch" || mode === "peek" || mode === "hidePeek") {
			if (now < patLoveUntil) return "love";
			if (hoverTime > 0.28) {
				// 悬停初期开心，持续悬停后稳定为爱心，不再周期来回切换
				return hoverTime < 1.35 ? "happy" : "love";
			}
			// 被快速划过的鼠标吓到，躲起来时先慌张一下
			if (mode === "hidePeek" && now - hideStart < 420) return "panic";
			return null;
		}
		return null;
	}

	function updateExpression(now: number, dt: number): void {
		const next = desiredFace(now);
		if (next !== exprKey) {
			exprKey = next;
			exprPopT = 0;
		}
		if (exprPopT < 1) {
			exprPopT = Math.min(1, exprPopT + dt / HEAD_POP_DURATION);
		}
	}

	/** 头部独立惯性：随身体角速度产生滞后摆动。 */
	function updateHeadInertia(dt: number): void {
		const target = clamp(-body.angVel * 0.055, -0.2, 0.2);
		headLagVel += (70 * (target - headLag) - 11 * headLagVel) * dt;
		headLag += headLagVel * dt;
		headLag = clamp(headLag, -0.24, 0.24);
	}

	/** 四肢弹簧跟随，用于下落与落地时的惯性滞后。 */
	function springLimb(
		key: "armL" | "armR" | "legL" | "legR",
		target: number,
		stiffness: number,
		damping: number,
		dt: number,
	): void {
		limbVel[key] +=
			(stiffness * (target - anim[key]) - damping * limbVel[key]) * dt;
		anim[key] += limbVel[key] * dt;
	}

	/** 下落阶段肢体动画：双手因气流轻轻上扬并滞后，双腿自然下垂、近地微张。 */
	function updateFallingLimbs(now: number, dt: number): void {
		const airT = Math.max(0, (now - fallStart) / 1000);
		const speedNorm = clamp(body.vy / 900, 0, 1);
		const feetY = body.y + (H / 2) * Math.cos(body.angle);
		const distToGround = Math.max(0, groundY - feetY);
		const nearGround = 1 - clamp(distToGround / (H * 0.55), 0, 1);
		const lift = 0.3 + 0.24 * speedNorm;
		springLimb("armL", lift + 0.035 * Math.sin(airT * 8), 52, 9, dt);
		springLimb("armR", -(lift + 0.035 * Math.sin(airT * 8 + 0.9)), 52, 9, dt);
		const splay = 0.08 + nearGround * 0.15;
		springLimb("legL", splay + 0.03 * Math.sin(airT * 6), 46, 8.5, dt);
		springLimb("legR", -(splay - 0.03 * Math.sin(airT * 6)), 46, 8.5, dt);
		const relax = 1 - Math.exp(-9 * dt);
		anim.legLiftL += (nearGround * 8 - anim.legLiftL) * relax;
		anim.legLiftR += (nearGround * 8 - anim.legLiftR) * relax;
		const ease = 1 - Math.exp(-5 * dt);
		anim.headX += (0 - anim.headX) * ease;
		anim.headY += (0 - anim.headY) * ease;
		anim.breath += (0 - anim.breath) * ease;
		anim.yJiggle += (0 - anim.yJiggle) * ease;
		anim.stun = 0;
		anim.struggle = 0;
		updateHeadInertia(dt);
		anim.headAngle = headLag;
	}

	/** 落地恢复阶段的分层肢体动画：缓冲 → 轻盈踉跄 → 喘气 → 整理衣服。 */
	function updateStaggerLimbs(now: number, dt: number): void {
		const motion = staggerMotion(now);
		const stepBalance = motion.stepWave * motion.stepEnv * 0.13;
		const pantOpen = motion.pantWave * 0.028;
		const brush =
			Math.sin((motion.t - 0.94) * Math.PI * 2 * 3.2) * 0.055 * motion.tidyEnv;
		const armTargetL =
			STAND_ARM + stepBalance + pantOpen - 0.2 * motion.tidyEnv - brush;
		const armTargetR =
			-(STAND_ARM - stepBalance + pantOpen - 0.2 * motion.tidyEnv) + brush;
		const kickL = Math.max(0, motion.stepWave) * motion.stepEnv;
		const kickR = Math.max(0, -motion.stepWave) * motion.stepEnv;
		const legTargetL = STAND_LEG + kickL * 0.09;
		const legTargetR = -(STAND_LEG + kickR * 0.09);
		const liftTargetL = kickL * 9;
		const liftTargetR = kickR * 9;
		const stiff = motion.t < 0.22 ? 92 : 70;
		const damp = motion.t < 0.22 ? 14 : 12;
		springLimb("armL", armTargetL, stiff, damp, dt);
		springLimb("armR", armTargetR, stiff, damp, dt);
		springLimb("legL", legTargetL, stiff, damp, dt);
		springLimb("legR", legTargetR, stiff, damp, dt);
		const liftFollow = 1 - Math.exp(-12 * dt);
		anim.legLiftL += (liftTargetL - anim.legLiftL) * liftFollow;
		anim.legLiftR += (liftTargetR - anim.legLiftR) * liftFollow;
		const headTarget =
			-motion.stepWave * motion.stepEnv * 0.045 +
			motion.pantWave * 0.022 +
			motion.tidyEnv * 0.045;
		const follow = 1 - Math.exp(-11 * dt);
		anim.headAngle += (headTarget - anim.headAngle) * follow;
		anim.headX += (0 - anim.headX) * follow;
		anim.headY += (motion.tidyEnv * 1.4 - anim.headY) * follow;
		anim.breath = 0;
		anim.yJiggle = 0;
		anim.stun = 0;
		anim.struggle = 0;
		headLag = 0;
		headLagVel = 0;
	}

	// ------------------------------------------------------------ 领结飘带
	function ribbonAnchorWorld(side: number): { x: number; y: number } {
		const cos = Math.cos(body.angle);
		const sin = Math.sin(body.angle);
		const lx = side * 3.4 * scaleFactor;
		const ly = -H * 0.165;
		return {
			x: body.x + lx * cos - ly * sin,
			y: body.y + lx * sin + ly * cos,
		};
	}

	function resetRibbons(): void {
		ribbonChains.length = 0;
		const segment = 7.5 * scaleFactor;
		for (const side of [-1, 1]) {
			const anchor = ribbonAnchorWorld(side);
			const pts: VerletPoint[] = [];
			for (let i = 0; i < 6; i++) {
				const x = anchor.x + side * i * 0.6 * scaleFactor;
				const y = anchor.y + i * segment;
				pts.push({ x, y, px: x, py: y });
			}
			ribbonChains.push(pts);
		}
	}

	function updateRibbons(now: number, dt: number): void {
		if (!(mode === "grabbed" || mode === "falling")) {
			ribbonActive = false;
			ribbonChains.length = 0;
			return;
		}
		if (!ribbonActive || ribbonChains.length === 0) {
			resetRibbons();
			ribbonActive = true;
		}
		const segment = 7.5 * scaleFactor;
		const gravity = 1250 * scaleFactor;
		const damping = 0.965 ** (dt * 60);
		for (let ci = 0; ci < 2; ci++) {
			const pts = ribbonChains[ci];
			if (!pts) continue;
			const anchor = ribbonAnchorWorld(ci === 0 ? -1 : 1);
			pts[0].x = anchor.x;
			pts[0].y = anchor.y;
			pts[0].px = anchor.x;
			pts[0].py = anchor.y;
			for (let i = 1; i < pts.length; i++) {
				const p = pts[i];
				const vx = (p.x - p.px) * damping;
				const vy = (p.y - p.py) * damping;
				p.px = p.x;
				p.py = p.y;
				p.x += vx + Math.sin(now * 0.012 + i * 1.4 + ci * 2.1) * 0.12;
				p.y += vy + gravity * dt * dt;
			}
			for (let iteration = 0; iteration < 4; iteration++) {
				for (let i = 1; i < pts.length; i++) {
					const a = pts[i - 1];
					const b = pts[i];
					const dx = b.x - a.x;
					const dy = b.y - a.y;
					const d = Math.hypot(dx, dy) || 1;
					const diff = (d - segment) / d;
					if (i === 1) {
						b.x -= dx * diff;
						b.y -= dy * diff;
					} else {
						a.x += dx * diff * 0.5;
						a.y += dy * diff * 0.5;
						b.x -= dx * diff * 0.5;
						b.y -= dy * diff * 0.5;
					}
				}
				pts[0].x = anchor.x;
				pts[0].y = anchor.y;
			}
		}
	}

	// ---------------------------------------------------------------- 活动
	function noteActivity(now: number): void {
		lastActivity = now;
	}

	function enterWatch(now: number, settle = false): void {
		mode = "watch";
		body.pose = "neutral";
		body.angle = 0;
		body.angVel = 0;
		body.vx = 0;
		body.vy = 0;
		body.y = groundY - H / 2;
		body.squashVel += 1.5;
		hoverTime = 0;
		peekReadyAt = now + PEEK_SETTLE_MS;
		watchSettleStart = settle ? now : 0;
	}

	/** 从当前位置跑进侧栏（闲置归位/探头被惊动返回）。 */
	function startRunHome(now: number): void {
		const anchors = computeSidebarAnchors();
		sidebarHomeX = anchors.home;
		sidebarPeekX = anchors.peek;
		if (reducedMotion) {
			standX = sidebarHomeX;
			body.x = standX;
			enterWatch(now);
			return;
		}
		mode = "runHome";
		runPhase = 0;
		body.pose = "neutral";
		standX = sidebarHomeX;
		body.y = groundY - H / 2;
		body.angle = 0;
		body.angVel = 0;
		body.vx = 0;
		body.vy = 0;
		hoverTime = 0;
	}

	/** 闲置时从侧栏内走到内缘，探出半个身子张望用户。 */
	function startPeek(): void {
		const anchors = computeSidebarAnchors();
		sidebarHomeX = anchors.home;
		sidebarPeekX = anchors.peek;
		mode = "peek";
		runPhase = 0;
		body.pose = "neutral";
		body.angVel = 0;
		body.vx = 0;
		body.vy = 0;
		hoverTime = 0;
		if (reducedMotion) {
			body.x = sidebarPeekX;
			body.angle = 0.075;
			body.y = groundY - H / 2;
		}
	}

	/** 鼠标快速划过时的害羞躲藏：跑到屏幕左缘，只探出右半身偷看。 */
	function startHidePeek(now: number): void {
		const anchors = computeSidebarAnchors();
		sidebarHomeX = anchors.home;
		sidebarPeekX = anchors.peek;
		mode = "hidePeek";
		hideStart = now;
		hideUntil = now + HIDE_PEEK_MS;
		hideCooldownUntil = now + HIDE_COOLDOWN_MS;
		runPhase = 0;
		body.pose = "neutral";
		body.angVel = 0;
		body.vx = 0;
		body.vy = 0;
		hoverTime = 0;
		body.squashVel += 1.2;
		if (reducedMotion) {
			body.x = hidePeekX();
			body.angle = 0.1;
			body.y = groundY - H / 2;
		}
	}

	// ---------------------------------------------------------------- 抓取
	function startGrab(e: PointerEvent, now: number): boolean {
		if (mode !== "watch" && mode !== "peek" && mode !== "hidePeek") {
			return false;
		}
		if (!isPointerNear(e.clientX, e.clientY)) return false;
		pointer.x = e.clientX;
		pointer.y = e.clientY;
		pointer.lastT = now;
		pointer.lastMoveT = now;
		pointer.vx = 0;
		pointer.vy = 0;
		pointer.inside = true;
		const cos = Math.cos(-body.angle);
		const sin = Math.sin(-body.angle);
		const dx = pointer.x - body.x;
		const dy = pointer.y - body.y;
		const lx = dx * cos - dy * sin;
		const ly = dx * sin + dy * cos;
		const half = neutralHalfW();
		grabLocal = {
			x: clamp(lx, -half * 0.32, half * 0.32),
			y: clamp(ly, -H * 0.46, -H * 0.08),
		};
		mode = "grabbed";
		body.pose = "grabbed";
		grabStart = now;
		grabMoved = 0;
		maxLift = 0;
		angryShown = false;
		angryUntil = 0;
		shakeScore = 0;
		lastDirX = 0;
		lastShakeAt = 0;
		pointer.down = true;
		hoverTime = 0;
		ribbonActive = false;
		ribbonChains.length = 0;
		softLanding = false;
		struggle = 0;
		strugglePhase = 0;
		lookPhase = 0;
		pantPhase = 0;
		headLag = 0;
		headLagVel = 0;
		limbVel.armL = 0;
		limbVel.armR = 0;
		limbVel.legL = 0;
		limbVel.legR = 0;
		anim.stun = 1;
		// 从垂臂站姿无缝接上分层姿态，再在挣扎阶段平滑抬臂
		anim.armL = STAND_ARM;
		anim.armR = -STAND_ARM;
		anim.legL = STAND_LEG;
		anim.legR = -STAND_LEG;
		anim.legLiftL = 0;
		anim.legLiftR = 0;
		anim.headAngle = 0;
		anim.headX = 0;
		anim.headY = 1.5;
		anim.breath = 0;
		anim.yJiggle = 0;
		anim.struggle = 0;
		return true;
	}

	function trackShake(now: number): void {
		const speed = Math.hypot(pointer.vx, pointer.vy);
		if (speed < 750) return;
		const dir = Math.sign(pointer.vx);
		if (dir === 0) return;
		if (lastDirX !== 0 && dir !== lastDirX && now - lastShakeAt < 320) {
			shakeScore += 1;
			if (shakeScore >= 3 && !angryShown) {
				angryShown = true;
				angryUntil = now + 1600;
				// 确定性角速度扰动：按当前摆动方向反向施加，不引入随机抖动
				body.angVel += (Math.sin(strugglePhase) >= 0 ? -1 : 1) * 2.6;
			}
		}
		lastDirX = dir;
		lastShakeAt = now;
	}

	function releaseGrab(now: number): void {
		if (mode !== "grabbed") return;
		pointer.down = false;
		const held = now - grabStart;
		suppressClickUntil = now + 140;
		if (held < 260 && grabMoved < 12) {
			// 轻点：原地小跳一下，脸上保持爱心表情
			mode = "falling";
			body.pose = "neutral";
			softLanding = true;
			fallStart = now;
			patLoveUntil = now + 1700;
			standX = clamp(
				body.x,
				neutralHalfW() + 6,
				viewportW - neutralHalfW() - 6,
			);
			body.vx = 0;
			body.vy = -150 * scaleFactor;
			body.angVel = 0;
			anim.stun = 0;
			struggle = 0;
			return;
		}
		mode = "falling";
		body.pose = "grabbed";
		anim.stun = 0;
		struggle = 0;
		fallStart = now;
		// 保留当前肢体姿态与角速度，由弹簧自然延续成下落惯性
		// 只有刚移动过才继承抛出速度，静止悬空后松手应自然下落
		const recentMove = now - pointer.lastMoveT < 120;
		const pvx = recentMove ? pointer.vx : 0;
		const pvy = recentMove ? pointer.vy : 0;
		const vx = clamp(pvx * 0.5, -1200, 1200);
		const vy = clamp(pvy * 0.5, -1000, 1000);
		body.vx = body.vx * 0.35 + vx;
		body.vy = body.vy * 0.35 + vy;
		body.angVel = clamp(body.angVel + vx * 0.0018, -5, 5);
	}

	// ---------------------------------------------------------------- 更新
	function updateSag(dt: number): void {
		const cos = Math.cos(body.angle);
		const sin = Math.sin(body.angle);
		const velLocalX = body.vx * cos + body.vy * sin;
		const target = clamp(
			-velLocalX * 0.07 + body.angVel * 95 + Math.sin(body.angle) * 65,
			-36,
			36,
		);
		const k = 95;
		const c = 16;
		body.sagVel += (k * (target - body.sag) - c * body.sagVel) * dt;
		body.sag += body.sagVel * dt;
		body.sag = clamp(body.sag, -42, 42);

		// 落地挤压回弹
		body.squashVel += (-190 * body.squash - 14 * body.squashVel) * dt;
		body.squash += body.squashVel * dt;
		body.squash = clamp(body.squash, -4, 8);
	}

	function updateMode(now: number, dt: number): void {
		switch (mode) {
			case "watch": {
				body.pose = "neutral";
				body.x += (standX - body.x) * (1 - Math.exp(-7 * dt));
				body.y = groundY - H / 2;
				body.vx = 0;
				body.vy = 0;
				body.angle += (0 - body.angle) * (1 - Math.exp(-9 * dt));
				body.angVel = 0;
				break;
			}
			case "peek": {
				body.pose = "neutral";
				body.vx = 0;
				body.vy = 0;
				body.angVel = 0;
				const target = sidebarPeekX;
				const dx = target - body.x;
				const dist = Math.abs(dx);
				if (dist > 1.5) {
					if (reducedMotion) {
						body.x = target;
						body.angle = 0.075;
						body.y = groundY - H / 2;
						break;
					}
					// 从侧栏内走向内缘
					const dir = Math.sign(dx) || 1;
					const speed = Math.min(330 * scaleFactor, 85 + dist * 4.6);
					const step = dir * speed * dt;
					body.x = Math.abs(step) >= dist ? target : body.x + step;
					runPhase += dt * (9 + speed * 0.012);
					body.angle = dir * 0.055 + Math.sin(runPhase) * 0.018;
					body.y =
						groundY -
						H / 2 -
						Math.abs(Math.sin(runPhase * 0.85)) * 4.6 * scaleFactor;
				} else {
					// 停在侧栏内缘，探出身子慢慢张望
					body.x = target;
					runPhase = 0;
					const lean = reducedMotion
						? 0.08
						: 0.085 + Math.sin(now / 2400) * 0.02;
					body.angle += (lean - body.angle) * (1 - Math.exp(-6 * dt));
					body.y = groundY - H / 2;
				}
				break;
			}
			case "hidePeek": {
				body.pose = "neutral";
				body.vx = 0;
				body.vy = 0;
				body.angVel = 0;
				const target = hidePeekX();
				const dx = target - body.x;
				const dist = Math.abs(dx);
				if (dist > 1.5) {
					if (reducedMotion) {
						body.x = target;
						body.angle = 0.1;
						body.y = groundY - H / 2;
						break;
					}
					// 一溜小跑躲到屏幕左缘
					const dir = Math.sign(dx) || 1;
					const speed = Math.min(560 * scaleFactor, 150 + dist * 5.4);
					const step = dir * speed * dt;
					body.x = Math.abs(step) >= dist ? target : body.x + step;
					runPhase += dt * (11 + speed * 0.014);
					body.angle = dir * 0.07 + Math.sin(runPhase) * 0.02;
					body.y =
						groundY -
						H / 2 -
						Math.abs(Math.sin(runPhase * 0.85)) * 5 * scaleFactor;
				} else {
					// 贴着左缘探出半身，害羞地歪头偷看
					body.x = target;
					runPhase = 0;
					const lean = reducedMotion ? 0.1 : 0.1 + Math.sin(now / 1500) * 0.022;
					body.angle += (lean - body.angle) * (1 - Math.exp(-8 * dt));
					body.y = groundY - H / 2;
				}
				if (now >= hideUntil) {
					startRunHome(now);
				}
				break;
			}
			case "runHome": {
				body.pose = "neutral";
				const dir = Math.sign(standX - body.x) || 1;
				const dist = Math.abs(standX - body.x);
				const speed = Math.min(320 * scaleFactor, 90 + dist * 4.5);
				body.x += dir * speed * dt;
				runPhase += dt * (9 + speed * 0.012);
				body.angle = dir * 0.055 + Math.sin(runPhase) * 0.018;
				body.y =
					groundY -
					H / 2 -
					Math.abs(Math.sin(runPhase * 0.85)) * 5.5 * scaleFactor;
				if ((standX - body.x) * dir <= 2.5) {
					body.x = standX;
					enterWatch(now);
				}
				break;
			}
			case "grabbed": {
				const elapsedMs = now - grabStart;
				const inStun = elapsedMs < GRAB_STUN_MS;
				const cos = Math.cos(body.angle);
				const sin = Math.sin(body.angle);
				const ax = cos * grabLocal.x - sin * grabLocal.y;
				const ay = sin * grabLocal.x + cos * grabLocal.y;
				const anchorX = body.x + ax;
				const anchorY = body.y + ay;
				const avx = body.vx - body.angVel * ay;
				const avy = body.vy + body.angVel * ax;
				const targetX = clamp(pointer.x, 4, viewportW - 4);
				const targetY = clamp(pointer.y, 4, viewportH - 4);
				const ex = targetX - anchorX;
				const ey = targetY - anchorY;
				const stiffness = inStun ? 420 : 310;
				const damping = inStun ? 40 : 31;
				const fx = stiffness * ex - damping * avx;
				const fy = stiffness * ey - damping * avy;
				const gravity = 980;
				body.vx += fx * dt;
				body.vy += (fy + gravity) * dt;
				// 角度弹簧：身体像钟摆一样自然垂在抓取点下方，随鼠标移动轻摆
				const swingTarget = inStun
					? 0
					: clamp(
							-pointer.vx * 0.00011 +
								Math.sin(strugglePhase) * 0.075 * (0.25 + struggle),
							-0.34,
							0.34,
						);
				const angK = inStun ? 150 : 72;
				const angC = inStun ? 24 : 10.5;
				body.angVel +=
					(angK * (swingTarget - body.angle) - angC * body.angVel) * dt;
				if (!inStun) {
					body.angVel +=
						Math.sin(strugglePhase + 0.6) * (0.5 + 1.7 * struggle) * dt;
				}
				body.angVel = clamp(body.angVel, -6, 6);
				body.x += body.vx * dt;
				body.y += body.vy * dt;
				body.angle += body.angVel * dt;
				body.angle = clamp(body.angle, -0.5, 0.5);
				body.x = clamp(body.x, -Wg, viewportW + Wg);
				body.y = clamp(body.y, -H, viewportH + H);

				const feetY = body.y + (H / 2) * Math.cos(body.angle);
				const lift = Math.max(0, groundY - feetY);
				if (lift > maxLift) maxLift = lift;

				// 挣扎强度：移动越快、提得越高越强；鼠标静止时衰减
				const still = now - pointer.lastMoveT > 150;
				const speedNorm = still
					? 0
					: clamp(Math.hypot(pointer.vx, pointer.vy) / 1300, 0, 1);
				const heightNorm = clamp(
					Math.max(lift, maxLift * 0.65) / (H * 1.05),
					0,
					1,
				);
				let struggleTarget: number;
				if (inStun) {
					struggleTarget = 0;
				} else if (still) {
					struggleTarget = 0.12 + 0.16 * heightNorm;
				} else {
					struggleTarget = clamp(
						0.2 + 0.52 * speedNorm + 0.42 * heightNorm,
						0,
						1,
					);
				}
				const rate = struggleTarget > struggle ? 7 : still ? 1.6 : 3.2;
				struggle += (struggleTarget - struggle) * (1 - Math.exp(-rate * dt));

				if (!inStun) {
					const freq = 1.45 + 1.35 * speedNorm + 0.95 * heightNorm;
					strugglePhase += Math.PI * 2 * freq * dt;
					const lookFreq = 0.75 + 0.9 * struggle;
					lookPhase += Math.PI * 2 * lookFreq * dt;
					const pantFreq = 1.8 + 0.8 * speedNorm + 0.35 * (1 - struggle);
					pantPhase += Math.PI * 2 * pantFreq * dt;
				}

				const stunDecay = inStun
					? 1
					: Math.exp(-(elapsedMs - GRAB_STUN_MS) / 130);
				anim.stun = stunDecay;
				anim.struggle = struggle;
				if (inStun) {
					// 僵住：眼睛睁大（抓取立绘的惊讶表情）、肩膀微耸、四肢保持站姿
					headLag = 0;
					headLagVel = 0;
					anim.armL = STAND_ARM + 0.05;
					anim.armR = -(STAND_ARM + 0.05);
					anim.legL = STAND_LEG;
					anim.legR = -STAND_LEG;
					anim.legLiftL = 0;
					anim.legLiftR = 0;
					anim.headAngle = 0;
					anim.headX = 0;
					anim.headY = 2;
					anim.breath = 0;
					anim.yJiggle = 0;
					limbVel.armL = 0;
					limbVel.armR = 0;
					limbVel.legL = 0;
					limbVel.legR = 0;
				} else {
					// 四肢目标由正弦相位驱动，再经弹簧阻尼跟随 → 有惯性、无抖动
					const s = Math.sin(strugglePhase);
					const legAmp = 0.04 + 0.32 * struggle;
					const legTargetL = STAND_LEG + Math.max(0, s) * legAmp;
					const legTargetR = -(STAND_LEG + Math.max(0, -s) * legAmp);
					const liftAmp = 15 * struggle;
					const liftTargetL = Math.max(0, s) * liftAmp;
					const liftTargetR = Math.max(0, -s) * liftAmp;
					const armBase = STAND_ARM + (0.3 + 0.26 * struggle) * (1 - stunDecay);
					const armFlail =
						(0.05 + 0.12 * struggle) * Math.sin(strugglePhase + 0.7);
					springLimb("armL", armBase + armFlail, 58, 9, dt);
					springLimb("armR", -armBase + armFlail * 0.85, 58, 9, dt);
					springLimb("legL", legTargetL, 62, 10, dt);
					springLimb("legR", legTargetR, 62, 10, dt);
					const liftFollow = 1 - Math.exp(-11 * dt);
					anim.legLiftL += (liftTargetL - anim.legLiftL) * liftFollow;
					anim.legLiftR += (liftTargetR - anim.legLiftR) * liftFollow;

					updateHeadInertia(dt);
					anim.headAngle =
						Math.sin(lookPhase) * (0.018 + 0.032 * struggle) + headLag;
					anim.headX = Math.sin(lookPhase) * (1 + 2.8 * struggle);
					anim.headY = 1.2 + Math.sin(pantPhase) * 0.6;
					const pantAmp = 0.007 + 0.018 * (1 - 0.55 * struggle);
					anim.breath = Math.sin(pantPhase) * pantAmp;
					anim.yJiggle =
						-Math.abs(Math.sin(strugglePhase)) * 1.6 * struggle * scaleFactor;
				}
				break;
			}
			case "falling": {
				body.vy += 1500 * dt;
				body.vx *= Math.exp(-0.4 * dt);
				body.angVel += (-body.angle * 9 - body.angVel * 2.2) * dt;
				body.angle = clamp(body.angle, -0.8, 0.8);
				body.x += body.vx * dt;
				body.y += body.vy * dt;
				body.angle += body.angVel * dt;
				const hw = currentHalfW();
				if (body.x < hw) {
					body.x = hw;
					body.vx = Math.abs(body.vx) * 0.4;
				} else if (body.x > viewportW - hw) {
					body.x = viewportW - hw;
					body.vx = -Math.abs(body.vx) * 0.4;
				}
				if (!softLanding) {
					updateFallingLimbs(now, dt);
				} else {
					anim.stun = 0;
				}
				const hh = H / 2;
				const cos = Math.cos(body.angle);
				const sin = Math.sin(body.angle);
				let maxY = body.y - hh;
				const corners: Array<[number, number]> = [
					[-hw, -hh],
					[hw, -hh],
					[-hw, hh],
					[hw, hh],
				];
				for (const [lx, ly] of corners) {
					const wy = body.y + lx * sin + ly * cos;
					if (wy > maxY) maxY = wy;
				}
				if (maxY >= groundY) {
					body.y -= maxY - groundY;
					if (body.vy > 240) {
						const impact = Math.min(7, body.vy * 0.024);
						body.vy = -body.vy * 0.16;
						body.vx *= 0.62;
						body.angVel *= 0.45;
						body.squashVel += impact;
					} else {
						body.vy = 0;
						body.vx *= 0.5;
						standX = clamp(
							body.x,
							neutralHalfW() + 6,
							viewportW - neutralHalfW() - 6,
						);
						body.squashVel += 2.4;
						if (softLanding) {
							softLanding = false;
							body.sag = 0;
							body.sagVel = 0;
							body.x = standX;
							enterWatch(now);
							lastActivity = now;
						} else {
							staggerEntryAngle = clamp(body.angle, -0.5, 0.5);
							staggerStart = now;
							mode = "stagger";
							body.pose = "grabbed"; // 恢复阶段继续使用分层立绘
							limbVel.armL = 0;
							limbVel.armR = 0;
							limbVel.legL = 0;
							limbVel.legR = 0;
							body.angle = staggerEntryAngle;
							body.angVel = 0;
							body.vx = 0;
							body.vy = 0;
							body.x = standX;
							body.y = groundY - H / 2;
							headLag = 0;
							headLagVel = 0;
						}
					}
				}
				break;
			}
			case "stagger": {
				body.pose = "grabbed";
				body.x = standX;
				body.y = groundY - H / 2;
				body.vx = 0;
				body.vy = 0;
				// 落地倾斜角平滑回正
				body.angle += (0 - body.angle) * (1 - Math.exp(-11 * dt));
				body.angVel = 0;
				updateStaggerLimbs(now, dt);
				if (reducedMotion || now - staggerStart >= STAGGER_DURATION * 1000) {
					body.angle = 0;
					body.sag = 0;
					body.sagVel = 0;
					headLag = 0;
					headLagVel = 0;
					anim.stun = 0;
					anim.struggle = 0;
					// 分层头部缩小后头顶略低，切回站立图时用纵向回弹平滑补高
					enterWatch(now, true);
					lastActivity = now;
				}
				break;
			}
		}
	}

	function update(now: number, dt: number): void {
		if (!metricsReady) return;

		nearPet =
			pointer.inside &&
			canInteractWithPointer() &&
			isPointerNear(pointer.x, pointer.y);

		// 侧栏观看/探头/躲藏探头时鼠标靠近：开心 → 长时间悬停稳定为爱心
		if (
			(mode === "watch" || mode === "peek" || mode === "hidePeek") &&
			nearPet &&
			!pointer.down
		) {
			hoverTime += dt;
			// 躲藏时被找到就多探头停留一会儿，陪用户互动
			if (mode === "hidePeek") hideUntil = now + 900;
		} else {
			hoverTime = 0;
		}

		// 侧栏位置可能随布局变化，观看/探头时低频校准锚点
		if ((mode === "watch" || mode === "peek") && now >= nextHomeCheck) {
			nextHomeCheck = now + 1200;
			const anchors = computeSidebarAnchors();
			sidebarHomeX = anchors.home;
			sidebarPeekX = anchors.peek;
			if (mode === "watch" && Math.abs(standX - anchors.home) < 48) {
				standX = anchors.home;
			}
		}

		// 闲置行为：
		// 1) 不在侧栏 → 自动跑回侧栏继续观看；
		// 2) 已在侧栏且仍闲置 → 走到内缘探头张望用户（始终可见，不躲藏）
		if (
			mode === "watch" &&
			!pointer.down &&
			now - lastActivity >= options.idleDelayMs
		) {
			const anchors = computeSidebarAnchors();
			sidebarHomeX = anchors.home;
			sidebarPeekX = anchors.peek;
			if (Math.abs(body.x - sidebarHomeX) > 6) {
				startRunHome(now);
			} else if (now >= peekReadyAt && !nearPet) {
				startPeek();
			}
		}

		updateMode(now, dt);
		updateSag(dt);
		updateRibbons(now, dt);
		updateExpression(now, dt);

		// 光标提示：靠近角色时变成抓取手型
		let wantedCursor = "";
		if (
			pointer.inside &&
			canInteractWithPointer() &&
			(mode === "grabbed" ? pointer.down : nearPet)
		) {
			wantedCursor = mode === "grabbed" ? "grabbing" : "grab";
		}
		if (wantedCursor !== appliedCursor) {
			appliedCursor = wantedCursor;
			if (wantedCursor) {
				document.documentElement.dataset.shironePetCursor = wantedCursor;
			} else {
				delete document.documentElement.dataset.shironePetCursor;
			}
		}
	}

	// ---------------------------------------------------------------- 渲染
	function drawShadow(): void {
		const standingCenterY = groundY - H / 2;
		const lift = Math.max(0, standingCenterY - body.y);
		const factor = 1 - Math.min(0.55, lift / (H * 1.2));
		const alpha = 0.26 * (1 - Math.min(0.8, lift / (H * 1.4)));
		if (alpha <= 0.01) return;
		const rx = Wn * 0.56 * factor;
		const ry = Math.max(4, Wn * 0.12 * factor);
		const cx = body.x;
		const gradient = ctx.createRadialGradient(cx, groundY, 0, cx, groundY, rx);
		gradient.addColorStop(0, `rgba(15, 20, 30, ${alpha})`);
		gradient.addColorStop(0.62, `rgba(15, 20, 30, ${alpha * 0.55})`);
		gradient.addColorStop(1, "rgba(15, 20, 30, 0)");
		ctx.save();
		ctx.translate(cx, groundY);
		ctx.scale(1, ry / rx);
		ctx.translate(-cx, -groundY);
		ctx.fillStyle = gradient;
		ctx.beginPath();
		ctx.arc(cx, groundY, rx, 0, Math.PI * 2);
		ctx.fill();
		ctx.restore();
	}

	interface StaggerMotion {
		t: number;
		x: number;
		y: number;
		angleOffset: number;
		scaleX: number;
		scaleY: number;
		pant: number;
		pantEnv: number;
		pantWave: number;
		stepWave: number;
		stepEnv: number;
		tidyEnv: number;
	}

	/** 落地后的确定性时间线：轻盈踉跄 → 喘气 → 整理衣服，总时长 1.5s。 */
	function staggerMotion(now: number): StaggerMotion {
		const t = clamp((now - staggerStart) / 1000, 0, STAGGER_DURATION);
		// 阶段 1：0~0.68s 两次交替踉跄小步，幅度单调衰减（角度回正由 body.angle 弹簧负责）
		const stepEnv = clamp(t / 0.05, 0, 1) * clamp((0.68 - t) / 0.28, 0, 1);
		const stepSmooth = stepEnv * stepEnv * (3 - 2 * stepEnv);
		const stepWave = Math.sin((t / 0.44) * Math.PI * 2);
		const stepLean = stepWave * 0.095 * stepSmooth;
		const stepHop = (1 - Math.abs(stepWave)) * -3.4 * stepSmooth * scaleFactor;
		// 阶段 2：0.26~1.15s 喘气（呼吸起伏）
		const pantEnv =
			clamp((t - 0.26) / 0.16, 0, 1) * clamp((1.15 - t) / 0.26, 0, 1);
		const pantSmooth = pantEnv * pantEnv * (3 - 2 * pantEnv);
		const pant = Math.sin((t - 0.36) * Math.PI * 2 * 3.1) * pantSmooth;
		// 阶段 3：0.86~1.5s 整理衣服（轻抖衣物、重新挺直）
		const tidyEnv =
			clamp((t - 0.86) / 0.14, 0, 1) *
			clamp((STAGGER_DURATION - t) / 0.24, 0, 1);
		const tidySmooth = tidyEnv * tidyEnv * (3 - 2 * tidyEnv);
		const tidyWave = Math.sin((t - 0.94) * Math.PI * 2 * 2.4) * tidySmooth;
		const tidyBob = Math.abs(tidyWave) * -1.6 * scaleFactor;
		return {
			t,
			x:
				stepWave * 5.5 * stepSmooth * scaleFactor +
				tidyWave * 2.4 * scaleFactor,
			y: -pant * 1.7 * scaleFactor + stepHop + tidyBob,
			angleOffset: stepLean + tidyWave * 0.045,
			scaleX: 1 + pant * 0.018 + tidyWave * 0.01,
			scaleY: 1 + pant * 0.038 + Math.abs(tidyWave) * 0.008 - stepHop * 0.002,
			pant: pantSmooth,
			pantEnv,
			pantWave: pant,
			stepWave,
			stepEnv,
			tidyEnv,
		};
	}

	function drawBody(now: number, img: HTMLImageElement): void {
		const drawH = H;
		const drawW = H * NEUTRAL_RATIO;
		const k = drawH / LAYER_H;
		const count = 18;
		const sliceH = drawH / count;
		const peekMoving = mode === "peek" && Math.abs(body.x - sidebarPeekX) > 1.5;
		const hideMoving =
			mode === "hidePeek" && Math.abs(body.x - hidePeekX()) > 1.5;
		const running = mode === "runHome" || peekMoving || hideMoving;
		let bob = 0;
		let idleAngle = 0;
		let stride = 0;
		if (!reducedMotion) {
			if (mode === "watch") {
				// 侧栏观看：轻微呼吸起伏 + 缓慢左右张望的重心摆动
				bob = Math.sin(now / 1650) * 0.9 * scaleFactor;
				idleAngle = Math.sin(now / 2900) * 0.006;
			} else if (mode === "peek" && !peekMoving) {
				// 探头张望：呼吸 + 轻微左右观察
				bob = Math.sin(now / 1750) * 0.75 * scaleFactor;
				idleAngle = Math.sin(now / 2500) * 0.007;
			} else if (mode === "hidePeek" && !hideMoving) {
				// 躲在左缘偷看：轻轻呼吸与小幅探头
				bob = Math.sin(now / 1400) * 0.7 * scaleFactor;
				idleAngle = Math.sin(now / 1900) * 0.008;
			} else if (running) {
				stride = Math.sin(runPhase * 2) * 0.018;
			}
		}
		// 从分层姿态切回站立时，头顶略低：用纵向回弹平滑补高，避免瞬间跳变
		let settle = 1;
		if (watchSettleStart > 0) {
			const st = clamp((now - watchSettleStart) / 260, 0, 1);
			if (st >= 1) {
				watchSettleStart = 0;
			} else {
				const eased = 1 - (1 - st) ** 3;
				settle = LAYERED_HEIGHT_RATIO + (1 - LAYERED_HEIGHT_RATIO) * eased;
			}
		}
		ctx.save();
		ctx.translate(body.x, body.y + bob);
		ctx.rotate(body.angle + idleAngle);
		const breath = reducedMotion ? 0 : Math.sin(now / 1650) * 0.004;
		const scaleY =
			(1 - body.squash * 0.075) * (1 + breath) * (1 + stride) * settle;
		const scaleX =
			(1 + body.squash * 0.045) * (1 - breath * 0.6) * (1 - stride * 0.7);
		if (Math.abs(scaleX - 1) > 0.0005 || Math.abs(scaleY - 1) > 0.0005) {
			ctx.translate(0, drawH / 2);
			ctx.scale(scaleX, scaleY);
			ctx.translate(0, -drawH / 2);
		}
		const motion = running;
		const sway = reducedMotion ? 0 : motion ? 1.1 : 0.4;
		const speed = running ? 620 * scaleFactor : Math.hypot(body.vx, body.vy);
		for (let i = 0; i < count; i++) {
			const t = (i + 0.5) / count;
			let dx = body.sag * sway * t ** 1.6;
			// 裙摆与衣角随呼吸/奔跑轻轻飘动
			if (!reducedMotion && t > 0.44 && t < 0.8) {
				const clothBoost = motion ? 1.5 : 1;
				dx *= clothBoost;
				const amp = (motion ? 2.2 : 0.45) * scaleFactor;
				dx +=
					Math.sin(now * 0.0085 + t * 9) *
					amp *
					(0.35 + Math.min(1, speed / 620));
			}
			const dy = -drawH / 2 + i * sliceH;
			const sy = (img.naturalHeight * i) / count;
			const sh = img.naturalHeight / count;
			ctx.drawImage(
				img,
				0,
				sy,
				img.naturalWidth,
				sh,
				-drawW / 2 + dx,
				dy,
				drawW,
				sliceH + 0.65,
			);
		}
		// 整颗表情头部以瞳孔中点为锚点不透明覆盖，按原头发幅宽度 286 匹配比例
		if (exprKey) {
			const headImg = isReady(HEAD_IMAGE_KEY[exprKey]);
			if (headImg) {
				const meta = headMeta(exprKey);
				const s = NEUTRAL_HEAD_ANCHOR.width / meta.w;
				const pop = 1 + 0.025 * (1 - exprPopT) ** 3;
				const ex = -drawW / 2 + NEUTRAL_HEAD_ANCHOR.x * k;
				const ey = -drawH / 2 + NEUTRAL_HEAD_ANCHOR.y * k;
				ctx.save();
				ctx.translate(ex, ey);
				ctx.scale(pop, pop);
				ctx.drawImage(
					headImg,
					-meta.ax * s * k,
					-meta.ay * s * k,
					meta.w * s * k,
					meta.h * s * k,
				);
				ctx.restore();
			}
		}
		ctx.restore();
	}

	/**
	 * 分层骨骼式立绘：抓取、悬空、下落与落地恢复共用同一套分层绘制。
	 * 所有部件共用 402x900 透明画布与固定关节支点，头、躯干、双臂、双腿分别运动；
	 * 表情贴片在头部图层变换内绘制，随头部一起转动并直接覆盖脸部区域。
	 */
	function drawLayeredPose(now: number): void {
		const torso = isReady("torso");
		const head = isReady("head");
		const armLeft = isReady("armLeft");
		const armRight = isReady("armRight");
		const legLeft = isReady("legLeft");
		const legRight = isReady("legRight");
		if (!torso || !head || !armLeft || !armRight || !legLeft || !legRight) {
			return;
		}
		// 校验画布尺寸一致，避免关节支点错位
		const parts = [torso, head, armLeft, armRight, legLeft, legRight];
		if (
			parts.some(
				(img) => img.naturalWidth !== LAYER_W || img.naturalHeight !== LAYER_H,
			)
		) {
			return;
		}
		const drawH = H;
		const drawW = H * GRABBED_RATIO;
		const k = drawH / LAYER_H;
		const motion = mode === "stagger" ? staggerMotion(now) : null;
		const offsetX = motion ? motion.x : 0;
		const offsetY = motion ? motion.y : 0;
		const angleOffset = motion ? motion.angleOffset : 0;
		const extraSX = motion ? motion.scaleX : 1;
		const extraSY = motion ? motion.scaleY : 1;
		ctx.save();
		ctx.translate(body.x + offsetX, body.y + anim.yJiggle + offsetY);
		ctx.rotate(body.angle + angleOffset);
		const breathScale =
			mode === "stagger" ? 1 : 1 + anim.breath + anim.stun * 0.018;
		const sx = (1 + body.squash * 0.045) * extraSX;
		const sy = (1 - body.squash * 0.075) * extraSY * breathScale;
		if (Math.abs(sx - 1) > 0.0005 || Math.abs(sy - 1) > 0.0005) {
			ctx.translate(0, drawH / 2);
			ctx.scale(sx, sy);
			ctx.translate(0, -drawH / 2);
		}
		// 衣物/裙摆拖拽剪切：越靠下偏移越大
		const shear = reducedMotion ? 0 : (body.sag * 1.15) / (drawH / 2);
		if (Math.abs(shear) > 0.0005) {
			ctx.transform(1, 0, shear, 1, 0, 0);
		}
		const drawPart = (
			img: HTMLImageElement | null,
			px: number,
			py: number,
			rot: number,
			offX = 0,
			offY = 0,
			onTop?: (tx: number, ty: number) => void,
			localScale = 1,
		): void => {
			const lx = (px - 201) * k;
			const ly = (py - 450) * k;
			const tx = -drawW / 2 - lx;
			const ty = -drawH / 2 - ly;
			ctx.save();
			ctx.translate(lx + offX * k, ly + offY * k);
			ctx.rotate(rot);
			if (localScale !== 1) ctx.scale(localScale, localScale);
			if (img) ctx.drawImage(img, tx, ty, drawW, drawH);
			if (onTop) onTop(tx, ty);
			ctx.restore();
		};
		// 绘制顺序：双腿 → 躯干 → 双臂 → 头部，与静止立绘完全吻合
		drawPart(legLeft, JOINT.hipL.x, JOINT.hipL.y, anim.legL, 0, -anim.legLiftL);
		drawPart(
			legRight,
			JOINT.hipR.x,
			JOINT.hipR.y,
			anim.legR,
			0,
			-anim.legLiftR,
		);
		drawPart(torso, 201, 450, 0);
		drawPart(armLeft, JOINT.shoulderL.x, JOINT.shoulderL.y, anim.armL);
		drawPart(armRight, JOINT.shoulderR.x, JOINT.shoulderR.y, anim.armR);
		// 基础头始终打底（保留颈部/衣领/发缘衔接），围绕颈关节缩到与站立头同比例，
		// 表情头在相同局部变换内整颗不透明覆盖，五官与底头严格重合
		drawPart(
			head,
			JOINT.neck.x,
			JOINT.neck.y,
			anim.headAngle,
			anim.headX,
			anim.headY,
			(tx, ty) => {
				if (!exprKey) return;
				const headImg = isReady(HEAD_IMAGE_KEY[exprKey]);
				if (!headImg) return;
				const meta = headMeta(exprKey);
				const s = GRABBED_HEAD_ANCHOR.width / meta.w;
				const pop = 1 + 0.025 * (1 - exprPopT) ** 3;
				const ex = tx + GRABBED_HEAD_ANCHOR.x * k;
				const ey = ty + GRABBED_HEAD_ANCHOR.y * k;
				ctx.save();
				ctx.translate(ex, ey);
				ctx.scale(pop, pop);
				ctx.drawImage(
					headImg,
					-meta.ax * s * k,
					-meta.ay * s * k,
					meta.w * s * k,
					meta.h * s * k,
				);
				ctx.restore();
			},
			GRABBED_HEAD_SCALE,
		);
		ctx.restore();
	}

	/** 慌张/喘气时的汗滴：由时间相位决定循环，不使用随机数。 */
	function drawSweat(now: number, intensity: number, xShift = 0): void {
		if (intensity <= 0.03 || reducedMotion) return;
		const cos = Math.cos(body.angle);
		const sin = Math.sin(body.angle);
		const headLocal = { x: 0, y: -H * 0.3 };
		const hx = body.x + xShift + headLocal.x * cos - headLocal.y * sin;
		const hy = body.y + headLocal.x * sin + headLocal.y * cos;
		const drops = [
			{ side: -1, delay: 0.12 },
			{ side: 1, delay: 0.58 },
		];
		for (const drop of drops) {
			const cycle = ((now / 1000 + drop.delay) % 0.95) / 0.95;
			const alpha = Math.sin(cycle * Math.PI) * intensity * 0.85;
			if (alpha <= 0.02) continue;
			const x =
				hx +
				drop.side * (Wn * 0.34) +
				Math.sin(cycle * 5 + drop.delay * 4) * 1.4 * scaleFactor;
			const y = hy - H * 0.06 + cycle * 16 * scaleFactor;
			const r = 3.1 * scaleFactor;
			ctx.save();
			ctx.globalAlpha = alpha;
			ctx.translate(x, y);
			ctx.rotate(drop.side * 0.4);
			ctx.fillStyle = "#9ed8ff";
			ctx.strokeStyle = "rgba(62, 112, 158, 0.85)";
			ctx.lineWidth = Math.max(0.8, scaleFactor);
			ctx.beginPath();
			ctx.moveTo(0, -r * 2.2);
			ctx.bezierCurveTo(r * 1.1, -r * 0.6, r * 1.25, r * 1.4, 0, r * 1.4);
			ctx.bezierCurveTo(-r * 1.25, r * 1.4, -r * 1.1, -r * 0.6, 0, -r * 2.2);
			ctx.closePath();
			ctx.fill();
			ctx.stroke();
			ctx.beginPath();
			ctx.arc(-r * 0.25, r * 0.35, r * 0.32, 0, Math.PI * 2);
			ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
			ctx.fill();
			ctx.restore();
		}
	}

	function drawRibbons(): void {
		if (!ribbonActive || ribbonChains.length === 0) return;
		ctx.save();
		ctx.lineCap = "round";
		ctx.lineJoin = "round";
		for (const pts of ribbonChains) {
			if (pts.length < 2) continue;
			ctx.beginPath();
			ctx.moveTo(pts[0].x, pts[0].y);
			for (let i = 1; i < pts.length - 1; i++) {
				const mx = (pts[i].x + pts[i + 1].x) / 2;
				const my = (pts[i].y + pts[i + 1].y) / 2;
				ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
			}
			const last = pts[pts.length - 1];
			ctx.lineTo(last.x, last.y);
			ctx.strokeStyle = "rgba(43, 73, 103, 0.95)";
			ctx.lineWidth = 5.2 * scaleFactor;
			ctx.stroke();
			ctx.strokeStyle = "rgba(108, 155, 196, 0.95)";
			ctx.lineWidth = 2.7 * scaleFactor;
			ctx.stroke();
		}
		ctx.restore();
	}

	function render(now: number): void {
		if (!metricsReady) return;
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, viewportW, viewportH);
		drawShadow();
		if (body.pose === "grabbed") {
			drawLayeredPose(now);
		} else {
			const bodyImage = isReady("bodyNeutral");
			if (bodyImage) drawBody(now, bodyImage);
		}
		drawRibbons();
		// 汗滴：挣扎越强越明显；落地喘气阶段也会出现
		if (mode === "grabbed" && now - grabStart >= GRAB_STUN_MS) {
			drawSweat(now, clamp((struggle - 0.16) / 0.5, 0, 1));
		} else if (mode === "stagger") {
			const motion = staggerMotion(now);
			drawSweat(now, motion.pant * 0.9, motion.x);
		}
	}

	// ---------------------------------------------------------------- 循环
	let lastFrame = performance.now();
	function frame(now: number): void {
		if (destroyed) return;
		const dt = clamp((now - lastFrame) / 1000, 0.001, 0.05);
		lastFrame = now;
		update(now, dt);
		render(now);
		raf = requestAnimationFrame(frame);
	}

	// ---------------------------------------------------------------- 尺寸
	function recomputeMetrics(): void {
		viewportW = window.innerWidth;
		viewportH = window.innerHeight;
		dpr = Math.min(window.devicePixelRatio || 1, 2);
		canvas.width = Math.max(1, Math.round(viewportW * dpr));
		canvas.height = Math.max(1, Math.round(viewportH * dpr));
		scaleFactor = clamp(options.scale, 0.5, 1.6) * (viewportW < 768 ? 0.82 : 1);
		const prevGround = groundY;
		H = SPRITE_HEIGHT * scaleFactor;
		Wn = H * NEUTRAL_RATIO;
		Wg = H * GRABBED_RATIO;
		groundY = viewportH - GROUND_INSET;
		const anchors = computeSidebarAnchors();
		sidebarHomeX = anchors.home;
		sidebarPeekX = anchors.peek;
		if (!metricsReady) {
			standX = anchors.home;
			body.x = standX;
			body.y = groundY - H / 2;
			metricsReady = true;
		} else if (mode === "watch") {
			standX = anchors.home;
			body.x = clamp(body.x, Wn * 0.5 + 8, viewportW - Wn * 0.5 - 8);
			body.y = groundY - H / 2;
		} else if (mode === "peek") {
			body.x = clamp(body.x, Wn * 0.25, viewportW - Wn * 0.5 - 4);
			body.y = groundY - H / 2;
		} else if (mode === "runHome") {
			standX = anchors.home;
		} else if (mode === "hidePeek") {
			body.y = groundY - H / 2;
		} else if (prevGround) {
			body.y += groundY - prevGround;
			body.x = clamp(body.x, -Wn, viewportW + Wn);
		}
	}

	// ---------------------------------------------------------------- 事件
	function onPointerMove(e: PointerEvent): void {
		const now = performance.now();
		const dt = Math.max(0.001, (now - pointer.lastT) / 1000);
		const dx = e.clientX - pointer.x;
		const dy = e.clientY - pointer.y;
		if (pointer.lastT > 0 && dt < 0.25) {
			const nvx = dx / dt;
			const nvy = dy / dt;
			pointer.vx = pointer.vx * 0.5 + nvx * 0.5;
			pointer.vy = pointer.vy * 0.5 + nvy * 0.5;
		} else {
			pointer.vx = 0;
			pointer.vy = 0;
		}
		pointer.x = e.clientX;
		pointer.y = e.clientY;
		pointer.lastX = e.clientX;
		pointer.lastY = e.clientY;
		pointer.lastT = now;
		const moved = Math.hypot(dx, dy);
		if (moved > 0.4) pointer.lastMoveT = now;
		pointer.inside = true;
		const swipe =
			moved >= 10 &&
			moved <= 220 &&
			dt >= 0.005 &&
			dt < 0.2 &&
			moved / dt >= HIDE_SWIPE_SPEED;
		if (mode === "grabbed") {
			grabMoved += moved;
			trackShake(now);
		} else if (
			swipe &&
			now >= hideCooldownUntil &&
			(mode === "watch" || mode === "peek" || mode === "hidePeek")
		) {
			// 鼠标快速划过：害羞地跑到左缘躲起来探头偷看
			if (mode === "hidePeek") {
				hideUntil = now + HIDE_PEEK_MS;
				hideCooldownUntil = now + HIDE_COOLDOWN_MS;
			} else {
				startHidePeek(now);
			}
		} else if (
			moved > 0.4 &&
			mode === "peek" &&
			!isPointerNear(e.clientX, e.clientY)
		) {
			// 探头时鼠标在别处活动：回到侧栏内观看（始终可见，不躲藏）
			startRunHome(now);
		}
		noteActivity(now);
	}

	function onPointerDown(e: PointerEvent): void {
		if (e.pointerType === "mouse" && e.button !== 0) return;
		if (mode === "grabbed" || mode === "falling" || mode === "stagger") {
			return;
		}
		const now = performance.now();
		pointer.x = e.clientX;
		pointer.y = e.clientY;
		pointer.lastT = now;
		pointer.lastMoveT = now;
		pointer.inside = true;
		if (!startGrab(e, now)) return;
		noteActivity(now);
		suppressClickUntil = now + 140;
		e.preventDefault();
		e.stopPropagation();
	}

	function onPointerUp(e: PointerEvent): void {
		if (mode === "grabbed") {
			pointer.x = e.clientX;
			pointer.y = e.clientY;
			releaseGrab(performance.now());
			e.stopPropagation();
		}
		pointer.down = false;
	}

	function onPointerCancel(): void {
		if (mode === "grabbed") {
			releaseGrab(performance.now());
		}
		pointer.down = false;
	}

	function onDocumentLeave(): void {
		pointer.inside = false;
		pointer.lastT = 0;
		pointer.vx = 0;
		pointer.vy = 0;
	}

	function onWindowBlur(): void {
		pointer.inside = false;
		if (mode === "grabbed") {
			pointer.vx = 0;
			pointer.vy = 0;
			releaseGrab(performance.now());
		}
	}

	function onKeyOrScroll(): void {
		const now = performance.now();
		if (mode === "peek" && !pointer.down) {
			startRunHome(now);
		}
		noteActivity(now);
	}

	function onClickCapture(e: MouseEvent): void {
		const now = performance.now();
		if (now < suppressClickUntil && isPointerNear(e.clientX, e.clientY)) {
			e.preventDefault();
			e.stopPropagation();
		}
	}

	function onMotionChange(): void {
		reducedMotion =
			reducedQuery.matches ||
			document.documentElement.classList.contains("motion-reduced");
		if (reducedMotion) {
			if (mode === "runHome") {
				const anchors = computeSidebarAnchors();
				standX = anchors.home;
				sidebarHomeX = anchors.home;
				sidebarPeekX = anchors.peek;
				body.x = standX;
				enterWatch(performance.now());
			} else if (mode === "peek") {
				sidebarPeekX = computeSidebarAnchors().peek;
				body.x = sidebarPeekX;
				body.angle = 0.08;
				body.y = groundY - H / 2;
			} else if (mode === "hidePeek") {
				body.x = hidePeekX();
				body.angle = 0.1;
				body.y = groundY - H / 2;
			}
		}
	}

	const themeObserver = new MutationObserver(onMotionChange);
	themeObserver.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["class"],
	});

	window.addEventListener("pointermove", onPointerMove, { passive: true });
	window.addEventListener("pointerdown", onPointerDown, { capture: true });
	window.addEventListener("pointerup", onPointerUp);
	window.addEventListener("pointercancel", onPointerCancel);
	window.addEventListener("keydown", onKeyOrScroll);
	window.addEventListener("wheel", onKeyOrScroll, { passive: true });
	window.addEventListener("scroll", onKeyOrScroll, { passive: true });
	window.addEventListener("resize", recomputeMetrics);
	window.addEventListener("blur", onWindowBlur);
	document.addEventListener("pointerleave", onDocumentLeave);
	document.addEventListener("click", onClickCapture, { capture: true });
	reducedQuery.addEventListener("change", onMotionChange);

	// 交互态光标覆盖：需要压过页面内链接/按钮自身的 cursor 声明
	const cursorStyle = document.createElement("style");
	cursorStyle.setAttribute("data-shirone-pet-cursor-style", "");
	cursorStyle.textContent = [
		'html[data-shirone-pet-cursor="grab"], html[data-shirone-pet-cursor="grab"] * { cursor: grab !important; }',
		'html[data-shirone-pet-cursor="grabbing"], html[data-shirone-pet-cursor="grabbing"] * { cursor: grabbing !important; }',
	].join("\n");
	document.head.appendChild(cursorStyle);

	canvas.style.position = "fixed";
	canvas.style.left = "0";
	canvas.style.top = "0";
	canvas.style.width = "100vw";
	canvas.style.height = "100vh";
	canvas.style.pointerEvents = "none";
	canvas.style.zIndex = "35";
	canvas.style.display = "block";
	canvas.style.background = "transparent";

	recomputeMetrics();
	canvas.style.width = `${viewportW}px`;
	canvas.style.height = `${viewportH}px`;
	onMotionChange();
	lastActivity = performance.now();
	lastFrame = performance.now();
	raf = requestAnimationFrame(frame);

	function destroy(): void {
		if (destroyed) return;
		destroyed = true;
		cancelAnimationFrame(raf);
		window.removeEventListener("pointermove", onPointerMove);
		window.removeEventListener("pointerdown", onPointerDown, {
			capture: true,
		});
		window.removeEventListener("pointerup", onPointerUp);
		window.removeEventListener("pointercancel", onPointerCancel);
		window.removeEventListener("keydown", onKeyOrScroll);
		window.removeEventListener("wheel", onKeyOrScroll);
		window.removeEventListener("scroll", onKeyOrScroll);
		window.removeEventListener("resize", recomputeMetrics);
		window.removeEventListener("blur", onWindowBlur);
		document.removeEventListener("pointerleave", onDocumentLeave);
		document.removeEventListener("click", onClickCapture, {
			capture: true,
		});
		reducedQuery.removeEventListener("change", onMotionChange);
		themeObserver.disconnect();
		delete document.documentElement.dataset.shironePetCursor;
		appliedCursor = "";
		cursorStyle.remove();
	}

	return { destroy };
}
