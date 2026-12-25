/**
 * BederPOS 2027 — Unified i18n, Custom Labels, Currency, Category/Hours Translation & Dev Defaults.
 */

export const DEV_ABOUT_DEFAULTS = Object.freeze({
  systemName: "BederPOS 2027",
  version: "v2027.2",
  releaseDate: "2026-12-20",
  footerText: "© 2027 BederPOS جميع الحقوق محفوظة.",
  address: "",
  facebookUrl: "https://www.facebook.com/mhmd.bdyr.550296",
  websiteUrl: "",
  contacts: Object.freeze([
    { name: "م. أحمد بدير", phone: "01005381566" },
    { name: "م. علاء بدير", phone: "01005381516" },
    { name: "م. محمد بدير", phone: "01065228783" }
  ])
});

export const DEFAULT_WHATSAPP_TEMPLATE = `🧾 طلب جديد من *{place_name}*
رقم الفاتورة: *#{invoice_no}*
العميل: {customer_name}
{customer_phone_line}نوع الطلب: {order_type_line}
{payment_line}---
{items}
---
{discount_line}{delivery_line}*الإجمالي: {total}*
{note_line}`.trim();

export const CUSTOM_LABEL_DEFS = Object.freeze([
  { key: "myOrders", title: "زر متابعة طلباتي", defaultAr: "متابعة طلباتي", defaultEn: "My Orders" },
  { key: "categoriesDropdownLabel", title: "زر القائمة المنسدلة للأقسام", defaultAr: "📂 تصفح أقسام المنيو", defaultEn: "📂 Browse Categories" },
  { key: "viewCart", title: "زر عرض السلة", defaultAr: "عرض السلة", defaultEn: "View Cart" },
  { key: "devFooterText", title: "نص زر عن النظام والمطور (أسفل المنيو)", defaultAr: "© 2027 BederPOS جميع الحقوق محفوظة.", defaultEn: "© 2027 BederPOS All Rights Reserved." },
  { key: "managePlace", title: "زر إدارة المكان", defaultAr: "إدارة", defaultEn: "Manage" },
  { key: "sendWhatsApp", title: "زر إرسال الطلب عبر واتساب", defaultAr: "📲 إرسال الطلب عبر واتساب وحفظه", defaultEn: "📲 Send Order via WhatsApp" },
  { key: "delivery", title: "نوع الطلب: دليفري", defaultAr: "🛵 دليفري", defaultEn: "🛵 Delivery" },
  { key: "pickup", title: "نوع الطلب: تيك أواي", defaultAr: "🛍️ تيك أواي", defaultEn: "🛍️ Pickup" },
  { key: "dinein", title: "نوع الطلب: صالة", defaultAr: "🍽️ صالة", defaultEn: "🍽️ Dine-In" },
  { key: "luckyFeatureName", title: "اسم ميزة خصم الحظ الترحيبي", defaultAr: "خصم الحظ الترحيبي", defaultEn: "Lucky Welcome Discount" },
  { key: "futureToolsTab", title: "اسم تبويب الأدوات المستقبلية (إدارة المكان)", defaultAr: "أدوات مستقبلية", defaultEn: "Advanced Tools" },
  { key: "addonBatchLabel", title: "مسمى الأصناف الإضافية على الطلب", defaultAr: "أصناف إضافية", defaultEn: "Extra Items" }
]);

export const DICT = Object.freeze({
  ar: {
    openNow: "مفتوح الآن 🟢",
    closedNow: "مغلق الآن 🔴",
    searchPlaceholder: "ابحث عن وجبة أو صنف...",
    all: "الكل",
    bestseller: "الأكثر طلباً ⭐",
    spicy: "حار 🌶️",
    family: "عائلية",
    newItems: "جديد ✨",
    discountsFilter: "🔥 الخصومات",
    savedAmount: "وفّرت",
    selectCategory: "اختر القسم...",
    categoriesDropdownLabel: "📂 تصفح أقسام المنيو",
    instantSizeHint: "⚡ اضغط على الحجم للإضافة الفورية للسلة",
    byWeight: "⚖️ بالوزن",
    sizesCount: "أحجام",
    discountPct: "خصم",
    soldOut: "غير متوفر",
    startsFrom: "يبدأ من",
    perKg: "/كجم",
    noMatchingItems: "لا توجد أصناف مطابقة للبحث أو الفلتر الحالي.",
    itemDetails: "تفاصيل الصنف",
    chooseSize: "اختر الحجم:",
    chooseWeight: "اختر الوزن (سعر الكيلو:",
    weightHint: "اضغط على الوزن مرة للاختيار أو كرر الضغط لزيادته تلقائياً، أو اكتبه مباشرة:",
    manualWeight: "الوزن المختار (كجم):",
    resetWeight: "تصفير",
    optionalAddons: "إضافات اختيارية:",
    quantity: "الكمية:",
    itemNote: "ملاحظة على الصنف:",
    itemNotePlaceholder: "مثال: بدون بصل",
    addToCart: "أضف إلى السلة",
    viewCart: "عرض السلة",
    cartTitle: "🛒 سلة طلباتك",
    cartEmpty: "سلة طلباتك فارغة حالياً 🛒",
    colItem: "الصنف",
    colSize: "الحجم",
    colQty: "الكمية",
    colPrice: "السعر",
    colTotal: "الإجمالي",
    orderType: "نوع الطلب:",
    delivery: "🛵 دليفري",
    pickup: "🛍️ تيك أواي",
    dinein: "🍽️ صالة",
    customerName: "اسم العميل:",
    customerNamePh: "الاسم",
    customerPhone: "رقم الهاتف:",
    deliveryZone: "منطقة التوصيل:",
    selectZone: "-- اختر منطقة التوصيل --",
    addressLabel: "العنوان التفصيلي:",
    addressPh: "الشارع، رقم العمارة، الدور...",
    pickupTime: "ميعاد الاستلام:",
    pickup15: "خلال 15-20 دقيقة",
    pickup20: "خلال 20-30 دقيقة",
    pickup30: "خلال 30-45 دقيقة",
    pickup60: "خلال ساعة",
    tableNo: "رقم الطاولة:",
    tablePh: "مثال: 5",
    paymentMethod: "طريقة الدفع:",
    payCash: "💵 نقداً",
    payInstapay: "⚡ انستا باي",
    payVodafone: "📱 فودافون كاش",
    invoiceNote: "ملاحظة على الفاتورة (اختياري):",
    invoiceNotePh: "أي ملاحظات إضافية...",
    couponPh: "كود الخصم (مثال: OFFER-XXXX)",
    applyBtn: "تطبيق",
    couponNotFound: "كود الكوبون غير موجود.",
    couponApplied: "تم تطبيق",
    subtotal: "المجموع الفرعي:",
    deliveryFee: "التوصيل:",
    couponDiscount: "خصم الكوبون:",
    freeDelivery: "توصيل مجاني",
    grandTotal: "الإجمالي:",
    serviceFeeLabel: "الخدمة:",
    taxFeeLabel: "الضريبة:",
    tenantNotFoundTitle: "عذراً، هذا المتجر غير موجود أو تم تغيير رابطه.",
    tenantSuspendedTitle: "هذا المتجر متوقف مؤقتاً، يرجى التواصل مع الإدارة.",
    roundingLabel: "تقريب الفاتورة:",
    sendWhatsApp: "📲 إرسال الطلب عبر واتساب وحفظه",
    saveOrderOnly: "💾 حفظ الطلب فقط (بدون واتساب)",
    captainSummary: "📋 ملخص الطلب للكابتن / الويتر",
    captainModalTitle: "📋 ملخص الطلب للكابتن / الويتر",
    tableBadge: "طاولة رقم",
    printBtn: "🖨️ طباعة",
    closeBtn: "إغلاق",
    clearCart: "🗑️ إفراغ السلة",
    myOrders: "متابعة طلباتي",
    myOrdersTitle: "🧾 طلباتي ومتابعة الحالة",
    statusPending: "قيد الانتظار",
    statusConfirmed: "مؤكد",
    statusReady: "جاهز",
    statusDelivered: "مسلّم",
    statusRejected: "مرفوض",
    orderedAt: "وقت الطلب",
    elapsedSince: "منذ",
    completedIn: "اكتمل خلال",
    reorderBtn: "🔄 إعادة الطلب",
    addMoreItemsBtn: "➕ إضافة أصناف للطلب",
    addonBatchLabel: "أصناف إضافية",
    addonBannerPrefix: "➕ جاري إضافة أصناف على فاتورة #",
    cancelAddonBtn: "إلغاء",
    submitAddonBtn: "➕ إرسال الأصناف الإضافية للفاتورة",
    reorderedToast: "تمت إعادة إضافة أصناف الطلب إلى السلة",
    rejectionReason: "سبب الرفض",
    stepSent: "تم الإرسال",
    stepConfirmed: "مؤكد",
    stepReady: "جاهز",
    stepDelivered: "تم التسليم",
    noOrdersInStatus: "لا توجد طلبات في هذه الحالة حالياً.",
    invoicePrefix: "فاتورة #",
    totalLabel: "الإجمالي:",
    managePlace: "إدارة",
    luckyFeatureName: "خصم الحظ الترحيبي",
    futureToolsTab: "أدوات مستقبلية",
    callLabel: "اتصال",
    addedToast: "تمت إضافة",
    toCartToast: "إلى السلة",
    cartEmptyToast: "السلة فارغة!",
    reqNameToast: "يرجى كتابة اسم العميل.",
    reqAddressToast: "يرجى كتابة عنوان التوصيل.",
    reqTableToast: "يرجى تحديد رقم الطاولة.",
    orderSavedToast: "تم تسجيل الفاتورة",
    allowPopupToast: "اسمح بالنوافذ المنبثقة لعرض ملخص الكابتن.",
    dailyAvailable: "متاح يومياً",
    devAboutTitle: "عن النظام والمطور",
    devFooterText: "© 2027 BederPOS جميع الحقوق محفوظة.",
    devVersion: "الإصدار",
    devContacts: "أرقام التواصل",
    devSocial: "وسائل التواصل",
    devAddress: "العنوان",
    devWhatsappCta: "واتساب",
    devCallCta: "اتصال"
  },
  en: {
    openNow: "Open Now 🟢",
    closedNow: "Closed Now 🔴",
    searchPlaceholder: "Search dishes or items...",
    all: "All",
    bestseller: "Best Seller ⭐",
    spicy: "Spicy 🌶️",
    family: "Family",
    newItems: "New ✨",
    discountsFilter: "🔥 Discounts",
    savedAmount: "Save",
    selectCategory: "Select Category...",
    categoriesDropdownLabel: "📂 Browse Categories",
    instantSizeHint: "⚡ Tap any size to add immediately",
    byWeight: "⚖️ By Weight",
    sizesCount: "sizes",
    discountPct: "OFF",
    soldOut: "Sold Out",
    startsFrom: "From",
    perKg: "/kg",
    noMatchingItems: "No matching items found.",
    itemDetails: "Item Details",
    chooseSize: "Choose Size:",
    chooseWeight: "Choose Weight (Price/Kg:",
    weightHint: "Tap a weight once to select, or tap repeatedly to add more, or type directly:",
    manualWeight: "Selected Weight (kg):",
    resetWeight: "Reset",
    optionalAddons: "Optional Add-ons:",
    quantity: "Quantity:",
    itemNote: "Item Note:",
    itemNotePlaceholder: "e.g., No onions",
    addToCart: "Add to Cart",
    viewCart: "View Cart",
    cartTitle: "🛒 Your Cart",
    cartEmpty: "Your cart is currently empty 🛒",
    colItem: "Item",
    colSize: "Size",
    colQty: "Qty",
    colPrice: "Price",
    colTotal: "Total",
    orderType: "Order Type:",
    delivery: "🛵 Delivery",
    pickup: "🛍️ Pickup",
    dinein: "🍽️ Dine-In",
    customerName: "Customer Name:",
    customerNamePh: "Your name",
    customerPhone: "Phone Number:",
    deliveryZone: "Delivery Zone:",
    selectZone: "-- Select delivery zone --",
    addressLabel: "Full Address:",
    addressPh: "Street, building, floor...",
    pickupTime: "Pickup Time:",
    pickup15: "In 15-20 min",
    pickup20: "In 20-30 min",
    pickup30: "In 30-45 min",
    pickup60: "In 1 hr",
    tableNo: "Table Number:",
    tablePh: "e.g., 5",
    paymentMethod: "Payment Method:",
    payCash: "💵 Cash",
    payInstapay: "⚡ InstaPay",
    payVodafone: "📱 Vodafone Cash",
    invoiceNote: "Order Note (optional):",
    invoiceNotePh: "Any extra instructions...",
    couponPh: "Promo code (e.g., OFFER-XXXX)",
    applyBtn: "Apply",
    couponNotFound: "Coupon code not found.",
    couponApplied: "Applied",
    subtotal: "Subtotal:",
    deliveryFee: "Delivery:",
    couponDiscount: "Coupon Discount:",
    freeDelivery: "Free Delivery",
    grandTotal: "Total:",
    serviceFeeLabel: "Service:",
    taxFeeLabel: "Tax (VAT):",
    tenantNotFoundTitle: "Sorry, this store was not found or its link has changed.",
    tenantSuspendedTitle: "This store is temporarily unavailable. Please contact management.",
    roundingLabel: "Rounding:",
    sendWhatsApp: "📲 Send Order via WhatsApp",
    saveOrderOnly: "💾 Save Order Only (No WhatsApp)",
    captainSummary: "📋 Captain / Waiter Summary",
    captainModalTitle: "📋 Captain / Waiter Order Summary",
    tableBadge: "Table #",
    printBtn: "🖨️ Print",
    closeBtn: "Close",
    clearCart: "🗑️ Clear Cart",
    myOrders: "My Orders",
    myOrdersTitle: "🧾 My Orders & Status",
    statusPending: "Pending",
    statusConfirmed: "Confirmed",
    statusReady: "Ready",
    statusDelivered: "Delivered",
    statusRejected: "Rejected",
    orderedAt: "Ordered at",
    elapsedSince: "Elapsed",
    completedIn: "Completed in",
    reorderBtn: "🔄 Reorder",
    addMoreItemsBtn: "➕ Add Items to Order",
    addonBatchLabel: "Extra Items",
    addonBannerPrefix: "➕ Adding items to Invoice #",
    cancelAddonBtn: "Cancel",
    submitAddonBtn: "➕ Submit Extra Items to Order",
    reorderedToast: "Order items added back to cart",
    rejectionReason: "Rejection reason",
    stepSent: "Sent",
    stepConfirmed: "Confirmed",
    stepReady: "Ready",
    stepDelivered: "Delivered",
    noOrdersInStatus: "No orders with this status yet.",
    invoicePrefix: "Invoice #",
    totalLabel: "Total:",
    managePlace: "Manage",
    luckyFeatureName: "Lucky Welcome Discount",
    futureToolsTab: "Advanced Tools",
    callLabel: "Call",
    addedToast: "Added",
    toCartToast: "to cart",
    cartEmptyToast: "Cart is empty!",
    reqNameToast: "Please enter your name.",
    reqAddressToast: "Please enter your delivery address.",
    reqTableToast: "Please enter the table number.",
    orderSavedToast: "Order saved — Invoice",
    allowPopupToast: "Please allow popups to view Captain Summary.",
    dailyAvailable: "Open daily",
    devAboutTitle: "About System & Developer",
    devFooterText: "© 2027 BederPOS All Rights Reserved.",
    devVersion: "Version",
    devContacts: "Contact Numbers",
    devSocial: "Social Links",
    devAddress: "Address",
    devWhatsappCta: "WhatsApp",
    devCallCta: "Call"
  }
});

const CATEGORY_EN_MAP = Object.freeze({
  "جميع الأصناف": "All Items",
  "الكل": "All",
  "المشويات": "Grills",
  "مشويات": "Grills",
  "الوجبات": "Meals",
  "وجبات": "Meals",
  "الأطفال": "Kids Menu",
  "أطفال": "Kids Menu",
  "الغربي": "Western",
  "غربي": "Western",
  "الباستا": "Pasta",
  "باستا": "Pasta",
  "الطواجن": "Casseroles",
  "طواجن": "Casseroles",
  "الفتة": "Fattah",
  "فتة": "Fattah",
  "المقبلات": "Appetizers",
  "مقبلات": "Appetizers",
  "السلطات": "Salads",
  "سلطات": "Salads",
  "الشوربة": "Soups",
  "شوربة": "Soups",
  "الأرز": "Rice",
  "أرز": "Rice",
  "السندوتشات": "Sandwiches",
  "الساندوتشات": "Sandwiches",
  "سندوتشات": "Sandwiches",
  "ساندوتشات": "Sandwiches",
  "الحواوشي": "Hawawshi",
  "حواوشي": "Hawawshi",
  "الصواني": "Platters",
  "صواني": "Platters",
  "قسم الجزارة": "Butcher",
  "الجزارة": "Butcher",
  "جزارة": "Butcher",
  "مشروبات": "Drinks",
  "المشروبات": "Drinks",
  "حلويات": "Desserts",
  "الحلويات": "Desserts",
  "بيتزا": "Pizza",
  "البيتزا": "Pizza",
  "برجر": "Burgers",
  "البرجر": "Burgers",
  "كريب": "Crepes",
  "الكريب": "Crepes",
  "فطائر": "Pies",
  "الفطائر": "Pies",
  "إضافات": "Extras",
  "الإضافات": "Extras"
});

export function t(lang, key, customLabels = {}) {
  const safeLang = lang === "en" ? "en" : "ar";
  if (customLabels && typeof customLabels === "object") {
    const langOverride = String(customLabels[`${key}_${safeLang}`] || "").trim();
    if (langOverride) return langOverride;
    if (safeLang === "ar") {
      const baseOverride = String(customLabels[key] || "").trim();
      if (baseOverride) return baseOverride;
    }
  }
  return DICT[safeLang]?.[key] ?? DICT.ar[key] ?? key;
}

export function formatCurrency(place, lang = "ar") {
  const cur = String(place?.currency || "").trim();
  if (lang === "en") {
    if (!cur || cur === "ج.م" || cur === "جنيه" || cur === "جنية") return "EGP";
    return cur;
  }
  return cur || "ج.م";
}

export function translateCategoryName(cat, lang = "ar") {
  if (!cat) return "";
  const arName = String(typeof cat === "string" ? cat : (cat.name_ar || "")).trim();
  if (lang !== "en") return arName;
  const manualEn = typeof cat === "object" ? String(cat.name_en || "").trim() : "";
  if (manualEn) return manualEn;
  return CATEGORY_EN_MAP[arName] || arName;
}

export function translateHoursText(text, lang = "ar") {
  const raw = String(text || "").trim();
  if (!raw || lang !== "en") return raw;
  return raw
    .replace(/يومياً/g, "Daily")
    .replace(/يوميا/g, "Daily")
    .replace(/\bمن\b/g, "from")
    .replace(/حتى/g, "to")
    .replace(/إلى/g, "to")
    .replace(/ص(?=\s|$)/g, "AM")
    .replace(/م(?=\s|$)/g, "PM");
}

export function translateWeightLabel(kg, lang = "ar") {
  const n = Math.round(Number(kg || 0) * 1000) / 1000;
  if (lang === "en") {
    if (Math.abs(n - 0.125) < 0.001) return "1/8 Kg";
    if (Math.abs(n - 0.25) < 0.001) return "1/4 Kg";
    if (Math.abs(n - 0.33) < 0.01) return "1/3 Kg";
    if (Math.abs(n - 0.5) < 0.001) return "1/2 Kg";
    if (Math.abs(n - 0.75) < 0.001) return "3/4 Kg";
    if (Math.abs(n - 1) < 0.001) return "1 Kg";
    return `${n} Kg`;
  }
  if (Math.abs(n - 0.125) < 0.001) return "ثمن كيلو";
  if (Math.abs(n - 0.25) < 0.001) return "ربع كيلو";
  if (Math.abs(n - 0.33) < 0.01) return "تلت كيلو";
  if (Math.abs(n - 0.5) < 0.001) return "نص كيلو";
  if (Math.abs(n - 0.75) < 0.001) return "تلت أرباع كيلو";
  if (Math.abs(n - 1) < 0.001) return "1 كيلو";
  return `${n} كجم`;
}

export function translateSizeOrTerm(text, lang = "ar") {
  const raw = String(text ?? "").trim();
  if (!raw || lang !== "en") return raw;
  const exactMap = {
    "ثمن كيلو": "1/8 Kg",
    "ربع كيلو": "Quarter Kg",
    "ربع": "Quarter",
    "تلت كيلو": "Third Kg",
    "ثلث كيلو": "Third Kg",
    "تلت": "Third",
    "ثلث": "Third",
    "نص كيلو": "Half Kg",
    "نصف كيلو": "Half Kg",
    "نص": "Half",
    "نصف": "Half",
    "تلت أرباع كيلو": "3/4 Kg",
    "تلت ارباع كيلو": "3/4 Kg",
    "ثلاثة أرباع كيلو": "3/4 Kg",
    "كيلو": "1 Kg",
    "1 كيلو": "1 Kg",
    "صغير": "Small",
    "سمول": "Small",
    "وسط": "Medium",
    "ميديم": "Medium",
    "كبير": "Large",
    "لارج": "Large",
    "عائلي": "Family",
    "عادي": "Regular",
    "كومبو": "Combo",
    "سوبر": "Super",
    "دبل": "Double",
    "الكل": "All",
    "الأكثر طلباً ⭐": "Best Seller ⭐",
    "الأكثر طلباً": "Best Seller",
    "حار نار 🌶️": "Spicy 🌶️",
    "حار 🌶️": "Spicy 🌶️",
    "حار": "Spicy",
    "عائلية 👨‍👩‍👧‍👦": "Family 👨‍👩‍👧‍👦",
    "عائلية": "Family",
    "جديد ✨": "New ✨",
    "جديد": "New",
    "متاح يومياً": "Open daily"
  };
  if (exactMap[raw]) return exactMap[raw];
  return raw
    .replace(/تلت أرباع كيلو|تلت ارباع كيلو|ثلاثة أرباع كيلو/g, "3/4 Kg")
    .replace(/ربع كيلو/g, "Quarter Kg")
    .replace(/تلت كيلو|ثلث كيلو/g, "Third Kg")
    .replace(/نص كيلو|نصف كيلو/g, "Half Kg")
    .replace(/كيلو|كجم/g, "Kg")
    .replace(/دقيقة|دقائق/g, "min")
    .replace(/ساعة|ساعات/g, "hr")
    .replace(/صغير|سمول/g, "Small")
    .replace(/وسط|ميديم/g, "Medium")
    .replace(/كبير|لارج/g, "Large")
    .replace(/عائلي/g, "Family")
    .replace(/عادي/g, "Regular")
    .replace(/كومبو/g, "Combo")
    .replace(/جديد/g, "New");
}

export function isFoodDomain(domain) {
  return ["restaurant", "cafe", "bakery"].includes(String(domain || "restaurant").trim().toLowerCase());
}

export function getDefaultShowPrepTime(place, rules = {}) {
  if (typeof rules?.showPrepTime === "boolean") return rules.showPrepTime;
  return isFoodDomain(place?.business_domain);
}

const RETAIL_AR_EN_WORDS = Object.freeze({
  "تيشيرت": "T-Shirt", "قميص": "Shirt", "بنطلون": "Pants", "جينز": "Jeans",
  "فستان": "Dress", "جاكيت": "Jacket", "هودي": "Hoodie", "سويت شيرت": "Sweatshirt",
  "شورت": "Shorts", "بلوزة": "Blouse", "عباية": "Abaya", "طرحة": "Scarf",
  "حذاء": "Shoes", "كوتشي": "Sneakers", "شنطة": "Bag", "حقيبة": "Bag",
  "محفظة": "Wallet", "حزام": "Belt", "ساعة": "Watch", "نظارة": "Sunglasses",
  "عطر": "Perfume", "برفان": "Perfume", "كاب": "Cap", "اكسسوار": "Accessory",
  "اكسسوارات": "Accessories", "ملابس": "Apparel", "أحذية": "Footwear", "احذية": "Footwear",
  "مشويات": "Grills", "بيتزا": "Pizza", "برجر": "Burger", "ساندوتشات": "Sandwiches",
  "ساندوتش": "Sandwich", "كريب": "Crepe", "شاورما": "Shawarma", "دجاج": "Chicken",
  "فراخ": "Chicken", "لحم": "Meat", "لحمة": "Meat", "كفتة": "Kofta", "كباب": "Kebab",
  "طرب": "Tarb", "شيش": "Shish", "مقبلات": "Appetizers", "سلطات": "Salads",
  "سلطة": "Salad", "شوربة": "Soup", "أرز": "Rice", "ارز": "Rice", "مكرونة": "Pasta",
  "حلويات": "Desserts", "مشروبات": "Drinks", "عصائر": "Juices", "قهوة": "Coffee",
  "شاي": "Tea", "ماء": "Water", "مياه": "Water", "وجبة": "Meal", "وجبات": "Meals",
  "عروض": "Offers", "عرض": "Offer", "خصومات": "Discounts", "مميز": "Special",
  "الأكثر مبيعاً": "Best Seller", "الاكثر مبيعا": "Best Seller", "وصل حديثاً": "New Arrival",
  "موسمي": "Seasonal", "رجالي": "Men", "حريمي": "Women", "أطفال": "Kids", "اطفال": "Kids"
});

const HAS_ARABIC_RE = /[\u0600-\u06FF]/;

export async function autoTranslateArabicToEnglish(arText, { allowOnline = true, timeoutMs = 2500 } = {}) {
  const clean = String(arText || "").trim();
  if (!clean) return "";
  if (!HAS_ARABIC_RE.test(clean)) return clean;

  // 1) Fast local dictionary check (exact match first)
  if (CATEGORY_EN_MAP[clean]) return CATEGORY_EN_MAP[clean];
  if (RETAIL_AR_EN_WORDS[clean]) return RETAIL_AR_EN_WORDS[clean];
  const term = translateSizeOrTerm(clean, "en");
  if (term && term !== clean && !HAS_ARABIC_RE.test(term)) return term;

  // Word-by-word local lookup
  const parts = clean.split(/\s+/);
  const mappedParts = parts.map(p => CATEGORY_EN_MAP[p] || RETAIL_AR_EN_WORDS[p] || translateSizeOrTerm(p, "en"));
  const joined = mappedParts.join(" ").trim();
  if (joined && !HAS_ARABIC_RE.test(joined)) return joined;

  // 2) Optional quick online translation fallback (never blocks/throws on failure)
  if (!allowOnline || typeof fetch !== "function" || (typeof navigator !== "undefined" && navigator.onLine === false)) {
    return "";
  }
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), Math.max(800, timeoutMs)) : null;
  try {
    const res = await fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean)}&langpair=ar|en`, {
      signal: controller ? controller.signal : undefined
    });
    if (!res.ok) return "";
    const data = await res.json().catch(() => null);
    const out = String(data?.responseData?.translatedText || "").trim();
    if (!out || out.toUpperCase().includes("MYMEMORY WARNING") || out.toUpperCase().includes("QUERY LENGTH")) return "";
    if (HAS_ARABIC_RE.test(out)) return "";
    return out;
  } catch (e) {
    return "";
  } finally {
    if (timer) clearTimeout(timer);
  }
}
