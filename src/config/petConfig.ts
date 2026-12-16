import type { PetConfig } from "@/types/petConfig";
import { withUserConfig } from "../utils/config-overlay.ts";

/**
 * 桌面宠物：默认待在页面左侧栏内观看的角色挂件。
 *
 * 鼠标靠近时出现抓取手型，按住可提起角色（带物理摆动、衣物形变与表情变化）；
 * 默认站在侧栏内观看；鼠标静止达到 `idleDelayMs` 后会根据 x 轴距离跑向较近的
 * 屏幕左/右缘躲起来探头偷看，鼠标或键盘重新活动时再小跑回躲藏前的位置站好。
 */
export const petConfig: PetConfig = withUserConfig("pet", {
	enable: true,
	idleDelayMs: 120_000,
	scale: 1,
});
