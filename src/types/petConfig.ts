/**
 * 桌面宠物配置。
 *
 * 这是一种可选的桌面装饰能力：关闭时（`enable: false`）零 DOM、零脚本、
 * 零图片请求，不产生任何运行时开销。
 */
export interface PetConfig {
	/** 总开关：false 时不输出 DOM，也不加载宠物运行时与角色素材。 */
	enable: boolean;
	/** 停止操作闲置多久后自动跑回侧栏观看（毫秒），默认 2 分钟。 */
	idleDelayMs: number;
	/** 宠物显示缩放倍数，1 为默认大小。 */
	scale: number;
}
