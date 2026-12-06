import { relations, sql } from "drizzle-orm"
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  primaryKey,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"

// ============================================================================
// Enums
// ============================================================================

export const roleEnum = pgEnum("role", ["OWNER", "EDITOR", "VIEWER"])

export const productMasterSourceEnum = pgEnum("product_master_source", [
  "YAHOO_SHOPPING",
  "RAKUTEN_ICHIBA",
  "JANCODE_LOOKUP",
  "GS1_JICFS",
  "OTHER",
])

export const productMasterConfidenceEnum = pgEnum("product_master_confidence", [
  "HIGH",
  "MEDIUM",
  "LOW",
])

export const stockEventTypeEnum = pgEnum("stock_event_type", [
  "ADD",
  "CONSUME",
  "DISCARD",
  "MOVE",
  "EDIT",
])

export const shoppingListSourceEnum = pgEnum("shopping_list_source", ["AUTO", "MANUAL"])

export const shoppingListStatusEnum = pgEnum("shopping_list_status", [
  "OPEN",
  "BOUGHT",
  "CANCELLED",
])

// ============================================================================
// Helpers
// ============================================================================

const tsCol = (name: string) => timestamp(name, { withTimezone: true })

// 全テーブル共通の created_at / updated_at / deleted_at。
// drizzle 0.36 系は spread 経由の column reuse をサポートしている。
const timestamps = {
  createdAt: tsCol("created_at").notNull().defaultNow(),
  updatedAt: tsCol("updated_at").notNull().defaultNow(),
  deletedAt: tsCol("deleted_at"),
}

// 数量系の列は numeric(12,3) で保存する。drizzle の numeric は既定では文字列を返すが、
// API が JSON number で返す契約に合わせて mode: "number" で number のまま読み書きする
const quantityNumericConfig = { precision: 12, scale: 3, mode: "number" } as const

// ============================================================================
// Tables
// ============================================================================

export const users = pgTable("users", {
  id: uuid("id").primaryKey(),
  email: text("email").notNull().unique(),
  displayName: text("display_name").notNull(),
  avatarUrl: text("avatar_url"),
  locale: text("locale").notNull().default("ja-JP"),
  ...timestamps,
})

export const groups = pgTable("groups", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id),
  ...timestamps,
})

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id),
    role: roleEnum("role").notNull(),
    joinedAt: tsCol("joined_at").notNull(),
    ...timestamps,
  },
  (t) => [
    unique("memberships_user_group_unique").on(t.userId, t.groupId),
    index("memberships_user_idx").on(t.userId),
    index("memberships_group_idx").on(t.groupId),
  ],
)

export const invitations = pgTable("invitations", {
  id: uuid("id").primaryKey(),
  groupId: uuid("group_id")
    .notNull()
    .references(() => groups.id),
  inviterId: uuid("inviter_id")
    .notNull()
    .references(() => users.id),
  role: roleEnum("role").notNull(),
  token: text("token").notNull().unique(),
  expiresAt: tsCol("expires_at").notNull(),
  usedAt: tsCol("used_at"),
  usedBy: uuid("used_by").references(() => users.id),
  ...timestamps,
})

export const locations = pgTable("locations", {
  id: uuid("id").primaryKey(),
  groupId: uuid("group_id")
    .notNull()
    .references(() => groups.id),
  name: text("name").notNull(),
  sortOrder: integer("sort_order"),
  ...timestamps,
})

export const categories = pgTable("categories", {
  id: uuid("id").primaryKey(),
  groupId: uuid("group_id")
    .notNull()
    .references(() => groups.id),
  name: text("name").notNull(),
  sortOrder: integer("sort_order"),
  ...timestamps,
})

export const tags = pgTable(
  "tags",
  {
    id: uuid("id").primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id),
    name: text("name").notNull(),
    // API が trim + NFKC + lowercase で作る。partial unique index の対象 (同名タグの重複防止)。
    normalizedName: text("normalized_name").notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("tags_group_normalized_name_idx")
      .on(t.groupId, t.normalizedName)
      .where(sql`${t.deletedAt} IS NULL`),
  ],
)

export const productMasters = pgTable(
  "product_masters",
  {
    id: uuid("id").primaryKey(),
    jan: text("jan").notNull().unique(),
    name: text("name").notNull(),
    manufacturer: text("manufacturer"),
    brand: text("brand"),
    contentAmount: numeric("content_amount", quantityNumericConfig),
    contentUnit: text("content_unit"),
    categoryHint: text("category_hint"),
    imageUrl: text("image_url"),
    source: productMasterSourceEnum("source").notNull(),
    sourceRaw: jsonb("source_raw"),
    fetchedAt: tsCol("fetched_at").notNull(),
    confidence: productMasterConfidenceEnum("confidence"),
    ...timestamps,
  },
  (t) => [index("product_masters_fetched_at_idx").on(t.fetchedAt)],
)

export const items = pgTable(
  "items",
  {
    id: uuid("id").primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id),
    productMasterId: uuid("product_master_id").references(() => productMasters.id),
    name: text("name").notNull(),
    barcode: text("barcode"),
    categoryId: uuid("category_id").references(() => categories.id),
    defaultUnit: text("default_unit"),
    manufacturer: text("manufacturer"),
    memo: text("memo"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("items_group_product_master_idx")
      .on(t.groupId, t.productMasterId)
      .where(sql`${t.productMasterId} IS NOT NULL AND ${t.deletedAt} IS NULL`),
    uniqueIndex("items_group_barcode_idx")
      .on(t.groupId, t.barcode)
      .where(
        sql`${t.productMasterId} IS NULL AND ${t.barcode} IS NOT NULL AND ${t.deletedAt} IS NULL`,
      ),
  ],
)

export const itemTags = pgTable(
  "item_tags",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id),
    createdAt: tsCol("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.tagId] }), index("item_tags_tag_idx").on(t.tagId)],
)

export const itemPhotos = pgTable(
  "item_photos",
  {
    id: uuid("id").primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    storagePath: text("storage_path").notNull(),
    contentType: text("content_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    // pending = 行だけで object はまだ (または途中)、ready = object が置かれて見えるようになった。名前は提案で、変更は schema とこの 1 列だけ
    status: text("status").notNull(),
    width: integer("width"),
    height: integer("height"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    ...timestamps,
    // object の削除が済んだ (または object が無かった) 時刻。deleted_at があって null のものが「削除待ち」
    storageDeletedAt: tsCol("storage_deleted_at"),
  },
  (t) => [
    check("item_photos_byte_size_positive", sql`${t.byteSize} > 0`),
    check("item_photos_status_check", sql`${t.status} IN ('pending', 'ready')`),
    index("item_photos_item_idx").on(t.itemId, t.createdAt, t.id),
    // 一覧の先頭の写真 (group 内で item ごとの先頭 1 枚) を引く
    index("item_photos_ready_cover_idx")
      .on(t.groupId, t.itemId, t.createdAt, t.id)
      .where(sql`${t.deletedAt} IS NULL AND ${t.status} = 'ready'`),
    // 途中で止まった pending の行 (updated_at が古いもの) を sweep が引く
    index("item_photos_stale_pending_idx")
      .on(t.updatedAt)
      .where(sql`${t.status} = 'pending' AND ${t.deletedAt} IS NULL`),
    index("item_photos_pending_removal_idx")
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} IS NOT NULL AND ${t.storageDeletedAt} IS NULL`),
  ],
)

export const stocks = pgTable(
  "stocks",
  {
    id: uuid("id").primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id),
    quantity: numeric("quantity", quantityNumericConfig).notNull(),
    unit: text("unit").notNull(),
    useByDate: date("use_by_date"),
    bestBeforeDate: date("best_before_date"),
    openedAt: date("opened_at"),
    note: text("note"),
    ...timestamps,
  },
  (t) => [
    check("stocks_quantity_nonneg", sql`${t.quantity} >= 0`),
    index("stocks_group_use_by_idx").on(t.groupId, t.useByDate),
    index("stocks_group_best_before_idx").on(t.groupId, t.bestBeforeDate),
    index("stocks_group_location_idx").on(t.groupId, t.locationId),
    index("stocks_group_item_idx").on(t.groupId, t.itemId),
  ],
)

export const stockEvents = pgTable(
  "stock_events",
  {
    id: uuid("id").primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id),
    stockId: uuid("stock_id")
      .notNull()
      .references(() => stocks.id),
    eventType: stockEventTypeEnum("event_type").notNull(),
    quantityDelta: numeric("quantity_delta", quantityNumericConfig).notNull(),
    fromLocationId: uuid("from_location_id").references(() => locations.id),
    toLocationId: uuid("to_location_id").references(() => locations.id),
    occurredAt: tsCol("occurred_at").notNull(),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    reason: text("reason"),
    createdAt: tsCol("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("stock_events_group_occurred_idx").on(t.groupId, t.occurredAt.desc()),
    index("stock_events_stock_occurred_idx").on(t.stockId, t.occurredAt.desc()),
  ],
)

export const requirementSettings = pgTable("requirement_settings", {
  id: uuid("id").primaryKey(),
  groupId: uuid("group_id")
    .notNull()
    .unique()
    .references(() => groups.id),
  peopleCount: integer("people_count").notNull(),
  days: integer("days").notNull(),
  perCategorySettings: jsonb("per_category_settings"),
  ...timestamps,
})

export const shoppingListItems = pgTable("shopping_list_items", {
  id: uuid("id").primaryKey(),
  groupId: uuid("group_id")
    .notNull()
    .references(() => groups.id),
  itemId: uuid("item_id").references(() => items.id),
  name: text("name").notNull(),
  quantity: numeric("quantity", quantityNumericConfig).notNull(),
  unit: text("unit"),
  source: shoppingListSourceEnum("source").notNull(),
  status: shoppingListStatusEnum("status").notNull(),
  addedBy: uuid("added_by")
    .notNull()
    .references(() => users.id),
  ...timestamps,
})

export const notificationSettings = pgTable("notification_settings", {
  id: uuid("id").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .unique()
    .references(() => users.id),
  expiringNotifyEnabled: boolean("expiring_notify_enabled").notNull().default(true),
  expiringDaysBefore: integer("expiring_days_before").notNull().default(7),
  expiredNotifyEnabled: boolean("expired_notify_enabled").notNull().default(true),
  shortageNotifyEnabled: boolean("shortage_notify_enabled").notNull().default(true),
  invitationNotifyEnabled: boolean("invitation_notify_enabled").notNull().default(true),
  // 期限通知を JST の暦日 1 回に抑えるための、直近に通知した日付
  expiryNotifiedOn: date("expiry_notified_on"),
  ...timestamps,
})

// 端末ごとの Expo push token。1 ユーザーが複数端末を持てる。
export const pushTokens = pgTable(
  "push_tokens",
  {
    id: uuid("id").primaryKey(),
    // 端末登録はユーザーの物理削除で無意味になるので cascade。他テーブルの user 参照は既定 (no action) のまま。
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    createdAt: tsCol("created_at").notNull().defaultNow(),
    updatedAt: tsCol("updated_at").notNull().defaultNow(),
  },
  (t) => [index("push_tokens_user_idx").on(t.userId)],
)

// ============================================================================
// Relations
// ============================================================================

export const usersRelations = relations(users, ({ one, many }) => ({
  memberships: many(memberships),
  groupsCreated: many(groups, { relationName: "groupCreator" }),
  notificationSetting: one(notificationSettings),
}))

export const groupsRelations = relations(groups, ({ one, many }) => ({
  creator: one(users, {
    fields: [groups.createdBy],
    references: [users.id],
    relationName: "groupCreator",
  }),
  memberships: many(memberships),
  invitations: many(invitations),
  locations: many(locations),
  categories: many(categories),
  tags: many(tags),
  items: many(items),
  itemPhotos: many(itemPhotos),
  stocks: many(stocks),
  stockEvents: many(stockEvents),
  requirementSetting: one(requirementSettings),
  shoppingListItems: many(shoppingListItems),
}))

export const membershipsRelations = relations(memberships, ({ one }) => ({
  user: one(users, { fields: [memberships.userId], references: [users.id] }),
  group: one(groups, { fields: [memberships.groupId], references: [groups.id] }),
}))

export const invitationsRelations = relations(invitations, ({ one }) => ({
  group: one(groups, { fields: [invitations.groupId], references: [groups.id] }),
  inviter: one(users, {
    fields: [invitations.inviterId],
    references: [users.id],
    relationName: "invitationInviter",
  }),
  usedByUser: one(users, {
    fields: [invitations.usedBy],
    references: [users.id],
    relationName: "invitationUsedBy",
  }),
}))

export const locationsRelations = relations(locations, ({ one, many }) => ({
  group: one(groups, { fields: [locations.groupId], references: [groups.id] }),
  stocks: many(stocks),
}))

export const categoriesRelations = relations(categories, ({ one, many }) => ({
  group: one(groups, { fields: [categories.groupId], references: [groups.id] }),
  items: many(items),
}))

export const productMastersRelations = relations(productMasters, ({ many }) => ({
  items: many(items),
}))

export const itemsRelations = relations(items, ({ one, many }) => ({
  group: one(groups, { fields: [items.groupId], references: [groups.id] }),
  productMaster: one(productMasters, {
    fields: [items.productMasterId],
    references: [productMasters.id],
  }),
  category: one(categories, { fields: [items.categoryId], references: [categories.id] }),
  stocks: many(stocks),
  itemTags: many(itemTags),
  photos: many(itemPhotos),
  shoppingListItems: many(shoppingListItems),
}))

export const itemPhotosRelations = relations(itemPhotos, ({ one }) => ({
  group: one(groups, { fields: [itemPhotos.groupId], references: [groups.id] }),
  item: one(items, { fields: [itemPhotos.itemId], references: [items.id] }),
  creator: one(users, { fields: [itemPhotos.createdBy], references: [users.id] }),
}))

export const tagsRelations = relations(tags, ({ one, many }) => ({
  group: one(groups, { fields: [tags.groupId], references: [groups.id] }),
  itemTags: many(itemTags),
}))

export const itemTagsRelations = relations(itemTags, ({ one }) => ({
  item: one(items, { fields: [itemTags.itemId], references: [items.id] }),
  tag: one(tags, { fields: [itemTags.tagId], references: [tags.id] }),
}))

export const stocksRelations = relations(stocks, ({ one, many }) => ({
  group: one(groups, { fields: [stocks.groupId], references: [groups.id] }),
  item: one(items, { fields: [stocks.itemId], references: [items.id] }),
  location: one(locations, { fields: [stocks.locationId], references: [locations.id] }),
  events: many(stockEvents),
}))

export const stockEventsRelations = relations(stockEvents, ({ one }) => ({
  group: one(groups, { fields: [stockEvents.groupId], references: [groups.id] }),
  stock: one(stocks, { fields: [stockEvents.stockId], references: [stocks.id] }),
  fromLocation: one(locations, {
    fields: [stockEvents.fromLocationId],
    references: [locations.id],
    relationName: "stockEventFrom",
  }),
  toLocation: one(locations, {
    fields: [stockEvents.toLocationId],
    references: [locations.id],
    relationName: "stockEventTo",
  }),
  actor: one(users, { fields: [stockEvents.actorUserId], references: [users.id] }),
}))

export const requirementSettingsRelations = relations(requirementSettings, ({ one }) => ({
  group: one(groups, { fields: [requirementSettings.groupId], references: [groups.id] }),
}))

export const shoppingListItemsRelations = relations(shoppingListItems, ({ one }) => ({
  group: one(groups, { fields: [shoppingListItems.groupId], references: [groups.id] }),
  item: one(items, { fields: [shoppingListItems.itemId], references: [items.id] }),
  addedByUser: one(users, { fields: [shoppingListItems.addedBy], references: [users.id] }),
}))

export const pushTokensRelations = relations(pushTokens, ({ one }) => ({
  user: one(users, { fields: [pushTokens.userId], references: [users.id] }),
}))

export const notificationSettingsRelations = relations(notificationSettings, ({ one }) => ({
  user: one(users, { fields: [notificationSettings.userId], references: [users.id] }),
}))
