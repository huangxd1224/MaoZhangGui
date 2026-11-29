/**
 * 存档 —— Step 8
 *
 * 职责：把一局之外的进度写进 **sys.localStorage**：
 *   - bestWave            历史最高波次
 *   - totalCoins          累计金币
 *   - unlockedDishes      已解锁图鉴（拿过的菜品 id）
 *   - recipeBookProgress  菜谱进度（每道菜谱已解锁几样材料）
 *
 * 纪律：
 *   1. **键前缀读 Config.SAVE.keyPrefix**（maozhanggui_save_v1），代码里不写死；
 *      字段清单读 Config.SAVE.fields，写盘时只写清单里列出的字段。
 *   2. 每个字段一个键：`${keyPrefix}_${field}`（前缀与字段名都来自 Config）。
 *   3. 存储不可用（隐私模式 / 配额满）时**不能影响游戏**，读写都包 try/catch。
 *   4. 读盘只做一次（内存缓存），写盘是同步的 —— 存档量极小，一局写几次完全够用。
 */
import { sys } from 'cc';
import { PROTOTYPE_RECIPES, SAVE } from '../Config';

/** 存档内容（字段名与 Config.SAVE.fields 一一对应） */
export interface SaveData {
    /** 历史最高波次 */
    bestWave: number;
    /** 累计金币 */
    totalCoins: number;
    /** 已解锁图鉴：拿过的菜品 id */
    unlockedDishes: string[];
    /** 菜谱进度：菜谱 id → 已解锁材料数 */
    recipeBookProgress: { [recipeId: string]: number };
}

/** 空存档 */
function emptySave(): SaveData {
    return {
        bestWave: 0,
        totalCoins: 0,
        unlockedDishes: [],
        recipeBookProgress: {},
    };
}

/** 把任意值安全地转成数字 */
function toNumber(raw: unknown, fallback: number): number {
    const value = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(value) ? value : fallback;
}

/** 把任意值安全地转成字符串数组 */
function toStringArray(raw: unknown): string[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const result: string[] = [];
    for (const item of raw) {
        if (typeof item === 'string' && item.length > 0) {
            result.push(item);
        }
    }
    return result;
}

/** 把任意值安全地转成 { id: number } */
function toProgress(raw: unknown): { [recipeId: string]: number } {
    const result: { [recipeId: string]: number } = {};
    if (!raw || typeof raw !== 'object') {
        return result;
    }
    const source = raw as { [key: string]: unknown };
    for (const key of Object.keys(source)) {
        const value = toNumber(source[key], 0);
        if (value > 0) {
            result[key] = value;
        }
    }
    return result;
}

export class SaveManager {
    /** 内存缓存（读一次盘后一直用） */
    private static cache: SaveData | null = null;

    /**
     * 存档键名。
     * @param field 字段名（来自 Config.SAVE.fields）
     */
    public static keyFor(field: string): string {
        return `${SAVE.keyPrefix}_${field}`;
    }

    /**
     * 读存档（带缓存）。
     * 字段清单读 Config.SAVE.fields，键前缀读 Config.SAVE.keyPrefix。
     */
    public static load(): SaveData {
        if (SaveManager.cache) {
            return SaveManager.cache;
        }
        const data = emptySave();
        for (const field of SAVE.fields) {
            const raw = SaveManager.readRaw(field);
            if (raw === null) {
                continue;
            }
            let parsed: unknown = null;
            try {
                parsed = JSON.parse(raw);
            } catch (e) {
                // 存档损坏（手改过 / 旧版本格式）→ 当作没存
                continue;
            }
            switch (field) {
                case 'bestWave':
                    data.bestWave = toNumber(parsed, 0);
                    break;
                case 'totalCoins':
                    data.totalCoins = toNumber(parsed, 0);
                    break;
                case 'unlockedDishes':
                    data.unlockedDishes = toStringArray(parsed);
                    break;
                case 'recipeBookProgress':
                    data.recipeBookProgress = toProgress(parsed);
                    break;
                default:
                    break;
            }
        }
        SaveManager.cache = data;
        return data;
    }

    /** 写盘：只写 Config.SAVE.fields 里列出的字段 */
    public static flush(): void {
        const data = SaveManager.load();
        for (const field of SAVE.fields) {
            const value = data[field as keyof SaveData];
            SaveManager.writeRaw(field, value);
        }
    }

    /**
     * 记录历史最高波次。
     * **对局中每推进一波就写一次** —— 中途关掉预览也不会丢最高波次。
     */
    public static recordBestWave(wave: number): void {
        const data = SaveManager.load();
        if (wave > data.bestWave) {
            data.bestWave = wave;
            SaveManager.flush();
        }
    }

    /**
     * 一局结束时合并进度（最高波次 / 累计金币 / 已解锁图鉴 / 菜谱进度）。
     * @param wave 本局到达的波次
     * @param coins 本局拿到的金币
     * @param dishes 本局解锁的菜品 id（图鉴）
     */
    public static recordRun(wave: number, coins: number, dishes: string[]): void {
        const data = SaveManager.load();
        let changed = false;
        if (wave > data.bestWave) {
            data.bestWave = wave;
            changed = true;
        }
        if (coins > 0) {
            data.totalCoins += coins;
            changed = true;
        }
        for (const id of dishes) {
            if (id && data.unlockedDishes.indexOf(id) < 0) {
                data.unlockedDishes.push(id);
                changed = true;
            }
        }
        data.unlockedDishes.sort();
        const progress = SaveManager.computeRecipeProgress(data.unlockedDishes);
        if (JSON.stringify(progress) !== JSON.stringify(data.recipeBookProgress)) {
            data.recipeBookProgress = progress;
            changed = true;
        }
        if (changed) {
            SaveManager.flush();
        }
    }

    /**
     * 记录已解锁图鉴（对局中解锁一道菜就调用一次 → 中途关掉预览也不丢）。
     * @param dishes 已解锁的菜品 id 列表
     */
    public static recordUnlockedDishes(dishes: string[]): void {
        const data = SaveManager.load();
        let changed = false;
        for (const id of dishes) {
            if (id && data.unlockedDishes.indexOf(id) < 0) {
                data.unlockedDishes.push(id);
                changed = true;
            }
        }
        if (!changed) {
            return;
        }
        data.unlockedDishes.sort();
        const progress = SaveManager.computeRecipeProgress(data.unlockedDishes);
        if (JSON.stringify(progress) !== JSON.stringify(data.recipeBookProgress)) {
            data.recipeBookProgress = progress;
        }
        SaveManager.flush();
    }

    /**
     * 菜谱进度 = 每道菜谱已解锁几样材料（材料来自已解锁图鉴）。
     * 菜谱表读 Config.PROTOTYPE_RECIPES，id 不写死。
     */
    public static computeRecipeProgress(unlocked: string[]): { [recipeId: string]: number } {
        const progress: { [recipeId: string]: number } = {};
        for (const recipe of PROTOTYPE_RECIPES) {
            let count = 0;
            for (const materialId of recipe.from) {
                if (unlocked.indexOf(materialId) >= 0) {
                    count++;
                }
            }
            if (count > 0) {
                progress[recipe.id] = count;
            }
        }
        return progress;
    }

    /** 历史最高波次（自检 / HUD 用） */
    public static get bestWave(): number {
        return SaveManager.load().bestWave;
    }

    /** 累计金币（自检用） */
    public static get totalCoins(): number {
        return SaveManager.load().totalCoins;
    }

    /** 已解锁图鉴（自检用） */
    public static get unlockedDishes(): string[] {
        return SaveManager.load().unlockedDishes;
    }

    /** 菜谱进度（自检用） */
    public static get recipeBookProgress(): { [recipeId: string]: number } {
        return SaveManager.load().recipeBookProgress;
    }

    /** 清空存档（调试用：验收时用来验证「关掉重开还在」） */
    public static clear(): void {
        SaveManager.cache = emptySave();
        for (const field of SAVE.fields) {
            try {
                const storage = sys.localStorage;
                if (storage) {
                    storage.removeItem(SaveManager.keyFor(field));
                }
            } catch (e) {
                // 忽略
            }
        }
    }

    /** 读一个字段的原始字符串 */
    private static readRaw(field: string): string | null {
        try {
            const storage = sys.localStorage;
            if (!storage) {
                return null;
            }
            return storage.getItem(SaveManager.keyFor(field));
        } catch (e) {
            return null;
        }
    }

    /** 写一个字段 */
    private static writeRaw(field: string, value: unknown): void {
        try {
            const storage = sys.localStorage;
            if (!storage) {
                return;
            }
            storage.setItem(SaveManager.keyFor(field), JSON.stringify(value));
        } catch (e) {
            // 存储不可用时不能影响游戏
        }
    }
}
