import type { PetConfig } from "@/types/petConfig";
import { withUserConfig } from "../utils/config-overlay.ts";

/**
 * 桌面宠物：默认待在页面左侧栏内观看的角色挂件。
 *
 * 鼠标靠近时出现抓取手型，按住可提起角色（带物理摆动、衣物形变与表情变化）；
 * 角色始终可见。闲置达到 `idleDelayMs` 后会从侧栏内走到内缘探头张望用户，
 * 鼠标或键盘有活动时再回到侧栏内继续观看。
 */
export const petConfig: PetConfig = withUserConfig("pet", {
	enable: true,
	idleDelayMs: 120_000,
	scale: 1,
});
