// The Agua runtime. The compiler puts this file in front of the C it generates.
//
// Every value is 64 bits: an integer, or a pointer to a reference-counted object. Values never change once shared, so
// they cannot form cycles and reference counting frees all of them. An object with one owner may be edited in place.
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <setjmp.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#ifdef __APPLE__
#include <TargetConditionals.h>
#include <mach-o/dyld.h>
#include <sys/random.h>
#endif

typedef int64_t I;
typedef struct Type Type;
typedef struct Obj { I rc; Type *ty; } Obj; // rc < 0: a constant, never freed
typedef Obj *P;
typedef struct { I err; I v; } R; // what a function with `fails` returns

typedef struct { const char *name; I n; const char *const *fields; Type *const *types; } Variant;
enum { T_FLOAT = -1, T_INT, T_BOOL, T_UNIT, T_STR, T_LIST, T_DATA, T_MAP, T_BYTES };
struct Type { int kind; const char *name; Type *elem; I nvars; const Variant *vars; I (*inv)(P); Type *val; };

typedef struct { Obj h; I tag; I f[]; } Data;
typedef struct { Obj h; I len, cap; I v[]; } List;
typedef struct { Obj h; I len, cap; char b[]; } Str;
// Keys and values alternate in `kv`, in insertion order. `slots` maps a hash to an entry's number plus one.
typedef struct { Obj h; I len, cap, *kv, n_slots; int32_t *slots; } Map;

static Type Ty_Float = {T_FLOAT}, Ty_Int = {T_INT}, Ty_Bool = {T_BOOL}, Ty_Unit = {T_UNIT}, Ty_Str = {T_STR}, Ty_Bytes = {T_BYTES}, Ty_StrList = {T_LIST, .elem = &Ty_Str};

#define D(p) ((Data *)(p))
#define L(p) ((List *)(p))
#define S(p) ((Str *)(p))
#define M(p) ((Map *)(p))
#define OWN __attribute__((cleanup(drop)))
#define UNIQUE(p) ((p)->rc == 1)

// ---- Traps ----

static char trap_msg[8192];
static const char *trap_pos = "";
static jmp_buf *search_jmp; // set while the test runner is trying an input
static jmp_buf *handler_jmp;
static I handler_steps;
static I process_clock, call_deadline;
static bool process_step(void);
static unsigned owner_ticks;
static bool has_processes;
static void unwind_layers(void);
static I search_steps, search_limit;
static char *stack_base;
#define STACK_MAX (6 << 20) // main threads get 8 MiB on Linux and macOS
enum { CASE_FAILED = 1, CASE_TOO_LONG };

static _Noreturn void trap(const char *msg, const char *pos) {
  if (msg != trap_msg) snprintf(trap_msg, sizeof trap_msg, "%s", msg);
  trap_pos = pos;
  if (handler_jmp || search_jmp) unwind_layers();
  if (handler_jmp) longjmp(*handler_jmp, CASE_FAILED);
  if (search_jmp) longjmp(*search_jmp, CASE_FAILED);
  fflush(stdout);
  fprintf(stderr, "trap: %s\n  at %s\n", trap_msg, pos);
  exit(101);
}

// Runs at every function entry and loop iteration.
static inline void tick(void) {
  char here;
  if (__builtin_expect(stack_base - &here > STACK_MAX, 0)) trap("the stack overflowed", "a function that calls itself too deeply");
#ifdef AGUA_PROCESSES
  if (call_deadline && process_clock++ == call_deadline) {
    handler_jmp = NULL;
    call_deadline = 0;
    trap("process call exceeded its deadline", "the prelude");
  }
  if (handler_steps && !--handler_steps) trap("process handler exceeded its step limit", "the prelude");
  if (has_processes && !handler_steps && !(++owner_ticks & 255)) process_step();
#endif
#ifdef AGUA_TEST
  if (!handler_steps && search_jmp && ++search_steps > search_limit) { unwind_layers(); longjmp(*search_jmp, CASE_TOO_LONG); }
#endif
}

#define ARITH(name, op, what)                                                                                          \
  static inline I name(I a, I b, const char *pos) {                                                                    \
    I r;                                                                                                               \
    if (__builtin_expect(op(a, b, &r), 0)) trap("integer overflow in `" what "`", pos);                                \
    return r;                                                                                                          \
  }
ARITH(add, __builtin_add_overflow, "+")
ARITH(sub, __builtin_sub_overflow, "-")
ARITH(mul, __builtin_mul_overflow, "*")
static inline I divi(I a, I b, const char *pos) {
  if (b == 0) trap("division by zero", pos);
  if (b == -1) return sub(0, a, pos);
  return a / b;
}
static inline I modi(I a, I b, const char *pos) {
  if (b == 0) trap("division by zero", pos);
  return b == -1 ? 0 : a % b;
}

static double unpack(I n) { double x; memcpy(&x, &n, 8); return x; }
static I pack(double x, const char *pos) {
  if (!__builtin_isfinite(x)) trap("Float overflow", pos);
  I n; memcpy(&n, &x, 8); return x == 0 ? 0 : n;
}
static I rt_fp_add(I a, I b, const char *pos) { return pack(unpack(a) + unpack(b), pos); }
static I rt_fp_sub(I a, I b, const char *pos) { return pack(unpack(a) - unpack(b), pos); }
static I rt_fp_mul(I a, I b, const char *pos) { return pack(unpack(a) * unpack(b), pos); }
static I rt_fp_div(I a, I b, const char *pos) {
  if (!b) trap("division by zero", pos);
  return pack(unpack(a) / unpack(b), pos);
}
static I rt_fp_value(I a, Type *t) { return a; }
static I rt_float_bits(I a, Type *t) { return a; }
static I rt_to_float(I a, Type *t) { return pack((double)a, "to_float"); }
static I rt_fp_trunc(I a, Type *t) { return (I)unpack(a); }
static I rt_fp_sqrt(I a, Type *t) {
  double x = unpack(a);
  if (x < 0) trap("negative square root", "sqrt");
#if __has_builtin(__builtin_elementwise_sqrt)
  return pack(__builtin_elementwise_sqrt(x), "sqrt");
#else
  return pack(__builtin_sqrt(x), "sqrt");
#endif
}

// ---- Memory ----

static void *alloc(size_t n) {
  void *p = malloc(n);
  if (!p) { fputs("out of memory\n", stderr); exit(102); }
  return p;
}
static inline bool boxed(const Type *t) { return t->kind >= T_STR; }
static inline P keep(P p) {
  if (p->rc > 0) p->rc++;
  return p;
}

// Freed objects wait in a list linked through `rc`, so dropping a long chain does not recurse.
static P dying;
static void rel(P p);
static void reap(void) {
  static bool busy;
  if (busy) return;
  busy = true;
  while (dying) {
    P p = dying;
    dying = (P)p->rc;
    if (p->ty->kind == T_LIST && boxed(p->ty->elem)) {
      for (I i = 0; i < L(p)->len; i++) rel((P)L(p)->v[i]);
    } else if (p->ty->kind == T_DATA) {
      const Variant *v = &p->ty->vars[D(p)->tag];
      for (I i = 0; i < v->n; i++) if (boxed(v->types[i])) rel((P)D(p)->f[i]);
    } else if (p->ty->kind == T_MAP) {
      for (I i = 0; i < M(p)->len; i++) {
        if (boxed(p->ty->elem)) rel((P)M(p)->kv[2 * i]);
        if (boxed(p->ty->val)) rel((P)M(p)->kv[2 * i + 1]);
      }
      free(M(p)->kv);
      free(M(p)->slots);
    }
    free(p);
  }
  busy = false;
}
// `p` is empty for a field whose last reader took it.
static inline void rel(P p) {
  if (p && p->rc > 0 && --p->rc == 0) {
    p->rc = (I)dying;
    dying = p;
    reap();
  }
}
static inline void drop(P *p) {
  if (*p) { P q = *p; *p = 0; rel(q); }
}
// longjmp skips cleanup attributes. Keep the owning slots alive until the guard unwinds them.
typedef struct Owned { P *slot; struct Owned *prev; } Owned;
static Owned *owned, *saved_owned;
static void forget(Owned *o) { if (o->slot) owned = o->prev; }
#ifdef AGUA_PROCESSES
#define WATCH(x) __attribute__((cleanup(forget))) Owned watch_##x = {handler_jmp ? &(x) : NULL, owned}; if (handler_jmp) owned = &watch_##x
#else
#define WATCH(x)
#endif
static inline P take(P *p) { P q = *p; *p = 0; return q; }
static inline void put(P *slot, P v) { P old = *slot; *slot = v; if (old) rel(old); }

static P mkdata(Type *t, I tag) {
  Data *d = alloc(sizeof *d + t->vars[tag].n * sizeof(I));
  d->h = (Obj){1, t};
  d->tag = tag;
  return (P)d;
}
// `{ ..base }`: the base itself when nothing else can see it, otherwise a copy.
static P edit(P p) {
  if (UNIQUE(p)) return p;
  P q = mkdata(p->ty, 0);
  const Variant *v = p->ty->vars;
  for (I i = 0; i < v->n; i++) {
    D(q)->f[i] = D(p)->f[i];
    if (boxed(v->types[i]) && D(p)->f[i]) keep((P)D(p)->f[i]);
  }
  rel(p);
  return q;
}
// Nothing reads this field again, so it moves out if the object has one owner.
static P take_field(P p, I i) {
  P x = (P)D(p)->f[i];
  if (!UNIQUE(p)) return keep(x);
  D(p)->f[i] = 0;
  return x;
}
static P mklist(Type *t, I len, I cap) {
  List *l = alloc(sizeof *l + cap * sizeof(I));
  *l = (List){{1, t}, len, cap};
  return (P)l;
}
static P mkstr(const char *b, I len) {
  Str *s = alloc(sizeof *s + len + 1);
  *s = (Str){{1, &Ty_Str}, len, len};
  if (len) memcpy(s->b, b, len);
  s->b[len] = 0;
  return (P)s;
}

// ---- Text ----

typedef struct { char *b; I len, cap; } Buf;
static void buf_add(Buf *b, const char *s, I n) {
  if (b->len + n + 1 > b->cap) {
    b->cap = (b->len + n + 1) * 2;
    b->b = realloc(b->b, b->cap);
    if (!b->b) { fputs("out of memory\n", stderr); exit(102); }
  }
  memcpy(b->b + b->len, s, n);
  b->len += n;
  b->b[b->len] = 0;
}
static void buf_c(Buf *b, const char *s) { buf_add(b, s, strlen(s)); }
static P buf_str(Buf *b) {
  P s = mkstr(b->b, b->len);
  free(b->b);
  return s;
}

static void show(Buf *b, I v, const Type *t) {
  char num[32];
  switch (t->kind) {
  case T_INT: buf_add(b, num, snprintf(num, sizeof num, "%lld", (long long)v)); return;
  case T_FLOAT: buf_add(b, num, snprintf(num, sizeof num, "%.17g", unpack(v))); return;
  case T_BOOL: buf_c(b, v ? "true" : "false"); return;
  case T_UNIT: buf_c(b, "()"); return;
  case T_STR:
    buf_c(b, "\"");
    for (I i = 0; i < S(v)->len; i++) {
      char c = S(v)->b[i];
      if (c == '\n') buf_c(b, "\\n");
      else if (c == '\t') buf_c(b, "\\t");
      else { if (c == '"' || c == '\\' || c == '$') buf_c(b, "\\"); buf_add(b, &c, 1); }
    }
    buf_c(b, "\"");
    return;
  case T_LIST:
    buf_c(b, "[");
    for (I i = 0; i < L(v)->len; i++) { if (i) buf_c(b, ", "); show(b, L(v)->v[i], t->elem); }
    buf_c(b, "]");
    return;
  case T_BYTES: buf_add(b, num, snprintf(num, sizeof num, "<%lld bytes>", (long long)S(v)->len)); return;
  case T_MAP:
    buf_c(b, "{");
    for (I i = 0; i < M(v)->len; i++) {
      if (i) buf_c(b, ", ");
      show(b, M(v)->kv[2 * i], t->elem);
      buf_c(b, ": ");
      show(b, M(v)->kv[2 * i + 1], t->val);
    }
    buf_c(b, "}");
    return;
  case T_DATA: {
    const Variant *k = &t->vars[D(v)->tag];
    buf_c(b, k->name);
    if (!k->n && !k->fields) return;
    buf_c(b, k->fields ? " { " : "(");
    for (I i = 0; i < k->n; i++) {
      if (i) buf_c(b, ", ");
      if (k->fields) { buf_c(b, k->fields[i]); buf_c(b, ": "); }
      show(b, D(v)->f[i], k->types[i]);
    }
    buf_c(b, k->fields ? " }" : ")");
  }
  }
}
// Interpolation writes text as it is; nested inside another value it is quoted.
static void interp(Buf *b, I v, const Type *t) {
  if (t->kind == T_STR) buf_add(b, S(v)->b, S(v)->len);
  else show(b, v, t);
}

// ---- Comparison ----

static I find(const Map *m, I key);
static bool same(I a, I b, const Type *t) {
  if (!boxed(t) || a == b) return a == b;
  if (t->kind == T_STR || t->kind == T_BYTES) return S(a)->len == S(b)->len && !memcmp(S(a)->b, S(b)->b, S(a)->len);
  if (t->kind == T_LIST) {
    if (L(a)->len != L(b)->len) return false;
    for (I i = 0; i < L(a)->len; i++) if (!same(L(a)->v[i], L(b)->v[i], t->elem)) return false;
    return true;
  }
  if (t->kind == T_MAP) {
    if (M(a)->len != M(b)->len) return false;
    for (I i = 0; i < M(a)->len; i++) {
      I j = find(M(b), M(a)->kv[2 * i]);
      if (j < 0 || !same(M(a)->kv[2 * i + 1], M(b)->kv[2 * j + 1], t->val)) return false;
    }
    return true;
  }
  if (D(a)->tag != D(b)->tag) return false;
  const Variant *k = &t->vars[D(a)->tag];
  for (I i = 0; i < k->n; i++) if (!same(D(a)->f[i], D(b)->f[i], k->types[i])) return false;
  return true;
}
static I cmp(P a, P b) {
  I n = S(a)->len < S(b)->len ? S(a)->len : S(b)->len;
  int c = memcmp(S(a)->b, S(b)->b, n);
  return c ? c : S(a)->len - S(b)->len;
}
static uint64_t mix(uint64_t h, uint64_t x) { h = (h ^ x) * 0x9E3779B97F4A7C15; return h ^ h >> 29; }
static uint64_t hash(I v, const Type *t) {
  uint64_t h = 7;
  if (t->kind == T_STR || t->kind == T_BYTES) for (I i = 0; i < S(v)->len; i++) h = (h ^ (unsigned char)S(v)->b[i]) * 0x100000001B3;
  else if (t->kind == T_LIST) for (I i = 0; i < L(v)->len; i++) h = mix(h, hash(L(v)->v[i], t->elem));
  else if (t->kind == T_MAP) for (I i = 0; i < M(v)->len; i++) h += hash(M(v)->kv[2 * i], t->elem); // in any order
  else if (t->kind == T_DATA) {
    const Variant *k = &t->vars[D(v)->tag];
    h = mix(h, D(v)->tag);
    for (I i = 0; i < k->n; i++) h = mix(h, hash(D(v)->f[i], k->types[i]));
  } else h = v;
  return mix(h, 1);
}
// The number of the entry with this key, or -1.
static I find(const Map *m, I key) {
  if (!m->len) return -1;
  for (I i = hash(key, m->h.ty->elem) & (m->n_slots - 1);; i = (i + 1) & (m->n_slots - 1)) {
    I n = m->slots[i];
    if (!n) return -1;
    if (same(m->kv[2 * (n - 1)], key, m->h.ty->elem)) return n - 1;
  }
}
static bool is_text(P s, const char *b, I n) { return S(s)->len == n && !memcmp(S(s)->b, b, n); }

// ---- Contracts and assertions ----

static _Noreturn void broken(const char *fn, const char *kind, const char *src, const char *pos) {
  snprintf(trap_msg, sizeof trap_msg, "`%s` broke `%s %s`", fn, kind, src);
  trap(trap_msg, pos);
}
static _Noreturn void bad_call(const char *fn, const char *src, const char *pos) {
  snprintf(trap_msg, sizeof trap_msg, "this call breaks `%s`'s `requires %s`", fn, src);
  trap(trap_msg, pos);
}
static _Noreturn void trap_value(const char *what, I v, const Type *t, const char *pos) {
  Buf b = {0};
  show(&b, v, t);
  snprintf(trap_msg, sizeof trap_msg, "%s %s", what, b.b);
  trap(trap_msg, pos);
}
static _Noreturn void unequal(const char *src, I a, I b, const Type *t, const char *pos) {
  Buf x = {0}, y = {0};
  show(&x, a, t);
  show(&y, b, t);
  snprintf(trap_msg, sizeof trap_msg, "assert %s\n    left:  %s\n    right: %s", src, x.b, y.b);
  trap(trap_msg, pos);
}
static _Noreturn void user_trap(P msg, const char *pos) { trap(S(msg)->b, pos); }

// ---- Built-in functions: each one consumes its arguments ----

static I at(P xs, I i, const char *pos) {
  if (i < 0 || i >= L(xs)->len) {
    snprintf(trap_msg, sizeof trap_msg, "index %lld is outside a list of %lld", (long long)i, (long long)L(xs)->len);
    trap(trap_msg, pos);
  }
  return L(xs)->v[i];
}
static P grow_list(P xs, I extra) {
  I len = L(xs)->len, need = len + extra;
  if (UNIQUE(xs)) {
    if (need <= L(xs)->cap) return xs;
    I cap = need * 2;
    List *l = realloc(xs, sizeof *l + cap * sizeof(I));
    if (!l) { fputs("out of memory\n", stderr); exit(102); }
    l->cap = cap;
    return (P)l;
  }
  P ys = mklist(xs->ty, len, need * 2);
  if (len) memcpy(L(ys)->v, L(xs)->v, len * sizeof(I));
  if (boxed(xs->ty->elem)) for (I i = 0; i < len; i++) keep((P)L(ys)->v[i]);
  rel(xs);
  return ys;
}
static I rt_len(P xs, Type *t) { I n = L(xs)->len; rel(xs); return n; }
static P rt_push(P xs, I x, Type *t) {
  xs = grow_list(xs, 1);
  L(xs)->v[L(xs)->len++] = x;
  return xs;
}
static P rt_set(P xs, I i, I x, Type *t) {
  at(xs, i, "a call to `set`");
  xs = grow_list(xs, 0);
  if (boxed(t->elem)) rel((P)L(xs)->v[i]);
  L(xs)->v[i] = x;
  return xs;
}
static P cat_list(P a, P b) {
  a = grow_list(a, L(b)->len);
  for (I i = 0, n = L(b)->len; i < n; i++) {
    L(a)->v[L(a)->len++] = L(b)->v[i];
    if (boxed(a->ty->elem)) keep((P)L(b)->v[i]);
  }
  rel(b);
  return a;
}
static P cat_str(P a, P b) {
  I n = S(a)->len, m = S(b)->len;
  if (!UNIQUE(a) || n + m > S(a)->cap) {
    I cap = (n + m) * 2;
    Str *s = alloc(sizeof *s + cap + 1);
    *s = (Str){{1, &Ty_Str}, n, cap};
    memcpy(s->b, S(a)->b, n);
    rel(a);
    a = (P)s;
  }
  memcpy(S(a)->b + n, S(b)->b, m);
  S(a)->len = n + m;
  S(a)->b[n + m] = 0;
  rel(b);
  return a;
}
static P rt_chars(P s, Type *t) {
  P out = mklist(t, 0, S(s)->len);
  for (I i = 0; i < S(s)->len;) {
    I n = 1;
    while (i + n < S(s)->len && ((unsigned char)S(s)->b[i + n] & 0xC0) == 0x80) n++;
    L(out)->v[L(out)->len++] = (I)mkstr(S(s)->b + i, n);
    i += n;
  }
  rel(s);
  return out;
}
static P rt_split(P s, P sep, Type *t) {
  if (!S(sep)->len) trap("`split` needs a separator; use `chars` to split every character", "a call to `split`");
  P out = mklist(t, 0, 4);
  char *from = S(s)->b, *end = from + S(s)->len;
  for (char *p = from; p + S(sep)->len <= end;) {
    if (memcmp(p, S(sep)->b, S(sep)->len)) { p++; continue; }
    out = rt_push(out, (I)mkstr(from, p - from), t);
    from = p += S(sep)->len;
  }
  out = rt_push(out, (I)mkstr(from, end - from), t);
  rel(s);
  rel(sep);
  return out;
}
static P rt_join(P xs, P sep, Type *t) {
  Buf b = {0};
  buf_c(&b, "");
  for (I i = 0; i < L(xs)->len; i++) {
    if (i) buf_add(&b, S(sep)->b, S(sep)->len);
    buf_add(&b, S(L(xs)->v[i])->b, S(L(xs)->v[i])->len);
  }
  rel(xs);
  rel(sep);
  return buf_str(&b);
}
static bool is_space(char c) { return c == ' ' || (c >= '\t' && c <= '\r'); }
static P rt_trim(P s, Type *t) {
  char *a = S(s)->b, *z = a + S(s)->len;
  while (a < z && is_space(*a)) a++;
  while (a < z && is_space(z[-1])) z--;
  P out = mkstr(a, z - a);
  rel(s);
  return out;
}
static P some(Type *option, I v) { P o = mkdata(option, 1); D(o)->f[0] = v; return o; }
// Leave conversion to the exact Agua parser in emitted programs.
static I rt_fp_short(P s, Type *t) { rel(s); return -1; }
static P rt_parse_int(P s, Type *t) {
  char *p = S(s)->b, *end = p + S(s)->len;
  bool neg = p < end && *p == '-', ok = p + neg < end;
  I n = 0;
  for (p += neg; ok && p < end; p++) {
    ok = *p >= '0' && *p <= '9' && !__builtin_mul_overflow(n, 10, &n) && !__builtin_sub_overflow(n, *p - '0', &n);
  }
  if (!neg) ok = ok && !__builtin_sub_overflow(0, n, &n); // built up as a negative, which reaches the smallest integer
  rel(s);
  return ok ? some(t, n) : mkdata(t, 0);
}

static I rt_size(P s, Type *t) { I n = S(s)->len; rel(s); return n; }
static I rt_byte(P s, I i, Type *t) {
  if (i < 0 || i >= S(s)->len) {
    snprintf(trap_msg, sizeof trap_msg, "byte %lld is outside a text of %lld", (long long)i, (long long)S(s)->len);
    trap(trap_msg, "a call to `byte`");
  }
  I b = (unsigned char)S(s)->b[i];
  rel(s);
  return b;
}
static P rt_slice(P s, I from, I to, Type *t) {
  I n = S(s)->len;
  if (from < 0 || to < from || to > n) {
    snprintf(trap_msg, sizeof trap_msg, "bytes %lld to %lld are outside a text of %lld", (long long)from, (long long)to, (long long)n);
    trap(trap_msg, "a call to `slice`");
  }
  if ((from < n && (S(s)->b[from] & 0xC0) == 0x80) || (to < n && (S(s)->b[to] & 0xC0) == 0x80))
    trap("this cuts a character in two", "a call to `slice`");
  P out = mkstr(S(s)->b + from, to - from);
  rel(s);
  return out;
}

static P rt_find_text(P s, P part, I from, Type *t) {
  I n = S(s)->len, m = S(part)->len, at = -1;
  if (from < 0 || from > n) {
    snprintf(trap_msg, sizeof trap_msg, "byte %lld is outside a text of %lld", (long long)from, (long long)n);
    trap(trap_msg, "a call to `find_text`");
  }
  for (I i = from; i + m <= n && at < 0; i++) if (!memcmp(S(s)->b + i, S(part)->b, m)) at = i;
  rel(s);
  rel(part);
  return at < 0 ? mkdata(t, 0) : some(t, at);
}
static P rt_utf8_length(P s, Type *t) {
  const unsigned char *p = (const unsigned char *)S(s)->b;
  I n = S(s)->len, count = 0;
  for (I i = 0; i < n; count++) {
#ifdef AGUA_PROCESSES
    tick();
    if (n - i >= 8) {
      uint64_t word;
      memcpy(&word, p + i, 8);
      if (!(word & UINT64_C(0x8080808080808080))) { i += 8; count += 7; continue; }
    }
#endif
    unsigned a = p[i++];
    if (a < 128) continue;
    if (a < 194 || a > 244 || i == n) goto invalid;
    unsigned b = p[i++];
    if ((b & 192) != 128 || (a == 224 && b < 160) || (a == 237 && b >= 160) ||
        (a == 240 && b < 144) || (a == 244 && b >= 144)) goto invalid;
    if (a >= 224 && (i == n || (p[i++] & 192) != 128)) goto invalid;
    if (a >= 240 && (i == n || (p[i++] & 192) != 128)) goto invalid;
  }
#ifdef AGUA_PROCESSES
  tick();
#endif
  rel(s);
  return some(t, count);
invalid:
  rel(s);
  return mkdata(t, 0);
}
static I rt_scan_ascii(P s, P stops, I from, Type *t) {
  I n = S(s)->len;
  if (from < 0 || from > n) {
    snprintf(trap_msg, sizeof trap_msg, "byte %lld is outside a text of %lld", (long long)from, (long long)n);
    trap(trap_msg, "a call to `scan_ascii`");
  }
  unsigned char stop[256] = {0};
  for (I i = 0; i < S(stops)->len; i++) stop[(unsigned char)S(stops)->b[i]] = 1;
  for (;;) {
#ifdef AGUA_PROCESSES
    tick();
#endif
    if (from == n) break;
    unsigned char c = S(s)->b[from];
    if (c < 32 || c > 126 || stop[c]) break;
    from++;
  }
  rel(s);
  rel(stops);
  return from;
}
static P rt_empty_bytes(Type *t) { P b = mkstr("", 0); b->ty = &Ty_Bytes; return b; }
static P bytes_room(P b, I extra) {
  I n = S(b)->len;
  if (UNIQUE(b) && n + extra <= S(b)->cap) return b;
  I cap = (n + extra) * 2;
  Str *s = alloc(sizeof *s + cap + 1);
  *s = (Str){{1, &Ty_Bytes}, n, cap};
  memcpy(s->b, S(b)->b, n);
  rel(b);
  return (P)s;
}
static P rt_push_bytes(P b, I v, I width, Type *t) {
  b = bytes_room(b, width);
  for (I i = 0; i < width; i++) S(b)->b[S(b)->len++] = (char)((uint64_t)v >> 8 * i);
  return b;
}
static P rt_set_bytes(P b, I at, I v, I width, Type *t) {
  if (at < 0 || at + width > S(b)->len) trap("these bytes are outside the buffer", "a call to `set_bytes`");
  b = bytes_room(b, 0);
  for (I i = 0; i < width; i++) S(b)->b[at + i] = (char)((uint64_t)v >> 8 * i);
  return b;
}
static P rt_push_text(P b, P s, Type *t) {
  b = bytes_room(b, S(s)->len);
  memcpy(S(b)->b + S(b)->len, S(s)->b, S(s)->len);
  S(b)->len += S(s)->len;
  rel(s);
  return b;
}
static P rt_push_all(P b, P c, Type *t) { return rt_push_text(b, c, t); }
static P rt_push_again(P b, I from, I count, Type *t) {
  I n = S(b)->len;
  if (from < 0 || count < 0 || (count > 0 && from >= n)) trap("these bytes are outside the buffer", "a call to `push_again`");
  if (count > (I)1 << 48) { fputs("out of memory\n", stderr); exit(102); }
  b = bytes_room(b, count);
  for (I i = 0; i < count; i++) S(b)->b[n + i] = S(b)->b[from + i];
  S(b)->len += count;
  return b;
}
static I rt_byte_count(P b, Type *t) { return rt_size(b, t); }
static I rt_byte_at(P b, I i, Type *t) { return rt_byte(b, i, t); }
static void in_bytes(P b, I from, I to, const char *where) {
  if (from < 0 || to < from || to > S(b)->len) trap("these bytes are outside the buffer", where);
}
static I rt_number_at(P b, I i, I width, Type *t) {
  in_bytes(b, i, i + width, "a call to `number_at`");
  uint64_t n = 0;
  for (I k = width; k-- > 0;) n = n << 8 | (unsigned char)S(b)->b[i + k];
  rel(b);
  return (I)n;
}
static P rt_copy_text(P b, I from, I to, Type *t) {
  in_bytes(b, from, to, "a call to `copy_text`");
  P s = mkstr(S(b)->b + from, to - from);
  rel(b);
  return s;
}
static P rt_copy_bytes(P b, I from, I to, Type *t) {
  in_bytes(b, from, to, "a call to `copy_bytes`");
  P s = rt_copy_text(b, from, to, t);
  s->ty = &Ty_Bytes;
  return s;
}
static P rt_ask_host(P b, Type *t) { trap("this system cannot do that", "a service of `worker`, or drawing with a GPU"); return b; }
static P rt_socket_io(I op, I id, I limit, P host, P data, Type *t) { trap("networking needs a native executable", "net"); return data; }
static I rt_digest(P b, I seed, Type *t) {
  I n = S(b)->len;
  uint64_t h = (uint64_t)seed * 5545529020109919103u + n;
  for (I i = 0; i < n; i += 8) {
    uint64_t x = 0;
    memcpy(&x, S(b)->b + i, n - i < 8 ? n - i : 8);
    x *= 5545529020109919103u;
    h = (h ^ x ^ x >> 32) * 5970901372927662009u;
    h ^= h >> 29;
  }
  h *= 2207594729465964107u;
  rel(b);
  return (I)(h ^ h >> 32);
}
static I rt_bit_and(I a, I b, Type *t) { return a & b; }
static I rt_bit_or(I a, I b, Type *t) { return a | b; }
static I rt_bit_xor(I a, I b, Type *t) { return a ^ b; }
static I rt_shift_left(I a, I n, Type *t) { return n < 0 || n > 63 ? 0 : (I)((uint64_t)a << n); }
static I rt_shift_right(I a, I n, Type *t) { return n < 0 || n > 63 ? 0 : (I)((uint64_t)a >> n); }

static P mkmap(Type *t, I cap, I n_slots) {
  Map *m = alloc(sizeof *m);
  *m = (Map){{1, t}, 0, cap, alloc(cap * 2 * sizeof(I)), n_slots, calloc(n_slots, sizeof(int32_t))};
  if (!m->slots) { fputs("out of memory\n", stderr); exit(102); }
  return (P)m;
}
static void index_entry(Map *m, I n) {
  I i = hash(m->kv[2 * n], m->h.ty->elem) & (m->n_slots - 1);
  while (m->slots[i]) i = (i + 1) & (m->n_slots - 1);
  m->slots[i] = n + 1;
}
static P rt_map(Type *t) { return mkmap(t, 4, 8); }
static P rt_put(P p, I key, I value, Type *t) {
  Map *m = M(p);
  if (!UNIQUE(p) || m->len == m->cap) { // move, or copy, into a map with room; at most half the slots are used
    I cap = m->len == m->cap ? m->cap * 2 : m->cap;
    Map *big = M(mkmap(p->ty, cap, cap * 2));
    big->len = m->len;
    memcpy(big->kv, m->kv, m->len * 2 * sizeof(I));
    for (I i = 0; i < m->len; i++) {
      index_entry(big, i);
      if (UNIQUE(p)) continue;
      if (boxed(p->ty->elem)) keep((P)big->kv[2 * i]);
      if (boxed(p->ty->val)) keep((P)big->kv[2 * i + 1]);
    }
    if (UNIQUE(p)) m->len = 0;
    rel(p);
    m = big;
  }
  I n = find(m, key);
  if (n >= 0) {
    if (boxed(m->h.ty->val)) rel((P)m->kv[2 * n + 1]);
    if (boxed(m->h.ty->elem)) rel((P)key);
    m->kv[2 * n + 1] = value;
  } else {
    m->kv[2 * m->len] = key;
    m->kv[2 * m->len + 1] = value;
    index_entry(m, m->len++);
  }
  return (P)m;
}
static P rt_lookup(P m, I key, Type *t) {
  I n = find(M(m), key), v = n < 0 ? 0 : M(m)->kv[2 * n + 1];
  P out = n < 0 ? mkdata(t, 0) : some(t, boxed(m->ty->val) ? (I)keep((P)v) : v);
  if (boxed(m->ty->elem)) rel((P)key);
  rel(m);
  return out;
}
static I rt_has(P m, I key, Type *t) {
  bool out = find(M(m), key) >= 0;
  if (boxed(m->ty->elem)) rel((P)key);
  rel(m);
  return out;
}
static P rt_keys(P m, Type *t) {
  P out = mklist(t, 0, M(m)->len);
  for (I i = 0; i < M(m)->len; i++) {
    I k = M(m)->kv[2 * i];
    out = rt_push(out, boxed(t->elem) ? (I)keep((P)k) : k, t);
  }
  rel(m);
  return out;
}

// ---- What the outside world provides to `main` ----

typedef struct Message Message;
typedef struct Inst Inst;
typedef void (*Delivery)(Inst *, Message *);
struct Message { Message *next; Delivery invoke; const char *flags; I args[]; };
struct Inst {
  const void *const *ops; Inst **slot, *prev; I n; const char *boxed; I *st;
  Inst *outer, *parent, *cursor;
  Message *first, *last;
  I capacity, count, restarts, steps, *initial;
  I caller_steps, deadline, outer_deadline;
  jmp_buf *caller_guard;
};
static Inst *layers, *processes, *boundary;
static void enter_layer(Inst *i) { i->outer = layers; layers = i; }
static void start_process(Inst *i, I capacity, I restarts, I steps, I deadline) {
  if (handler_steps) trap("cannot start a process in a handler", "the prelude");
  if (!processes) owner_ticks = 0;
  i->parent = processes;
  i->cursor = i;
  i->capacity = processes && !processes->capacity ? 0 : capacity;
  i->steps = steps;
  i->deadline = deadline;
  i->restarts = restarts;
  if (restarts && i->n) {
    i->initial = alloc(i->n * sizeof(I));
    for (I k = 0; k < i->n; k++) i->initial[k] = i->boxed[k] ? (I)keep((P)i->st[k]) : i->st[k];
  }
  processes = i;
  has_processes = true;
}
static void release_args(I *args, const char *flags) {
  for (I k = 0; flags[k]; k++) if (flags[k] == '1') rel((P)args[k]);
}
static R post_message(Inst *i, Delivery invoke, I *args, const char *flags, Type *e) {
  if (!i || i->count >= i->capacity) {
    release_args(args, flags);
    return (R){1, (I)mkdata(e, !i || !i->capacity)};
  }
  size_t bytes = strlen(flags) * sizeof(I);
  Message *m = alloc(sizeof(Message) + bytes);
  *m = (Message){NULL, invoke, flags};
  memcpy(m->args, args, bytes);
  if (i->count++) i->last->next = m; else i->first = m;
  i->last = m;
  return (R){0, 0};
}
static Message *pop_message(Inst *i) {
  Message *m = i->first;
  i->first = m->next;
  i->count--;
  return m;
}
static void cancel_process(Inst *target) {
  for (Inst *i = processes; i; i = i->parent) {
    i->capacity = 0;
    while (i->count) {
      Message *m = pop_message(i);
      release_args(m->args, m->flags);
      free(m);
    }
    if (i == target) break;
  }
}
static void leave(Inst *i) {
  if (i->steps) {
    cancel_process(i);
    processes = i->parent;
    has_processes = processes != NULL;
    if (i->initial) {
      for (I k = 0; k < i->n; k++) if (i->boxed[k]) rel((P)i->initial[k]);
      free(i->initial);
    }
  }
  layers = i->outer;
  *i->slot = i->prev;
  for (I k = 0; k < i->n; k++) if (i->boxed[k]) rel((P)i->st[k]);
}
static void unwind_layers(void) {
  if (!handler_jmp) { call_deadline = 0; owner_ticks = 0; }
  if (handler_jmp) while (owned != saved_owned) { drop(owned->slot); owned = owned->prev; }
  while (layers && layers != (handler_jmp ? boundary : NULL)) leave(layers);
  handler_steps = 0;
}
static void deliver(Inst *i, Message *m) {
  I caller_steps = handler_steps;
  jmp_buf *caller_guard = handler_jmp;
  Inst *caller_boundary = boundary;
  Owned *caller_owned = saved_owned;
  handler_jmp = NULL;
  handler_steps = i->steps + 1;
  if (i->restarts) {
    jmp_buf guard;
    boundary = layers;
    saved_owned = owned;
    handler_jmp = &guard;
    if (!setjmp(guard)) m->invoke(i, m);
    else {
      i->restarts--;
      for (I k = 0; k < i->n; k++) {
        if (i->boxed[k]) put((P *)&i->st[k], keep((P)i->initial[k]));
        else i->st[k] = i->initial[k];
      }
    }
  } else m->invoke(i, m);
  handler_steps = caller_steps;
  handler_jmp = caller_guard;
  boundary = caller_boundary;
  saved_owned = caller_owned;
  free(m);
}
static bool process_step(void) {
  if (!processes || handler_steps) return false;
  Inst *start = processes->cursor, *i = start;
  do {
    Inst *next = i->parent ? i->parent : processes;
    if (i->count) {
      processes->cursor = next;
      deliver(i, pop_message(i));
      return true;
    }
    i = next;
  } while (i != start);
  return false;
}
static void drain_process(Inst *i) {
  while (i->count) process_step();
}
static void before_call(Inst *i) {
  if (!i->steps) return;
  if (!i->capacity) trap("called a cancelled process", "the prelude");
  i->outer_deadline = call_deadline;
  if (i->deadline) {
    if (!call_deadline) process_clock = 0;
    if (!call_deadline || process_clock + i->deadline < call_deadline) call_deadline = process_clock + i->deadline;
  }
  while (i->count) deliver(i, pop_message(i));
  i->caller_steps = handler_steps;
  i->caller_guard = handler_jmp;
  handler_jmp = NULL;
  handler_steps = i->steps + 1;
}
static void after_call(Inst *i) {
  if (i->steps) { handler_steps = i->caller_steps; handler_jmp = i->caller_guard; call_deadline = i->outer_deadline; }
}

static int host_argc;
static char **host_argv;
static P file_error(Type *t, P path) {
  int e = errno;
  if (e == ENOENT || e == EACCES || e == EPERM) {
    P o = mkdata(t, e == ENOENT ? 0 : 1);
    D(o)->f[0] = (I)path;
    return o;
  }
  Buf b = {0};
  buf_add(&b, S(path)->b, S(path)->len);
  buf_c(&b, ": ");
  buf_c(&b, strerror(e));
  rel(path);
  P o = mkdata(t, 2);
  D(o)->f[0] = (I)buf_str(&b);
  return o;
}
static I host_Console_print(P s, Type *t, Type *e) {
  fwrite(S(s)->b, 1, S(s)->len, stdout);
  putchar('\n');
  rel(s);
  return 0;
}
static I host_Console_print_error(P s, Type *t, Type *e) {
  fflush(stdout);
  fwrite(S(s)->b, 1, S(s)->len, stderr);
  fputc('\n', stderr);
  rel(s);
  return 0;
}
static P host_Console_read_line(Type *t, Type *e) {
  char *line = 0;
  size_t cap = 0;
  fflush(stdout);
  ssize_t n = getline(&line, &cap, stdin);
  P out = n < 0 ? mkdata(t, 0) : some(t, (I)mkstr(line, n && line[n - 1] == '\n' ? n - 1 : n));
  free(line);
  return out;
}
static R host_Files_read(P path, Type *t, Type *e) {
  FILE *f = fopen(S(path)->b, "rb");
  if (!f) return (R){1, (I)file_error(e, path)};
  Buf b = {0};
  buf_c(&b, "");
  char chunk[65536];
  size_t n;
  while ((n = fread(chunk, 1, sizeof chunk, f))) buf_add(&b, chunk, n);
  if (ferror(f)) {
    P error = file_error(e, path);
    fclose(f);
    free(b.b);
    return (R){1, (I)error};
  }
  fclose(f);
  rel(path);
  return (R){0, (I)buf_str(&b)};
}
static R host_Files_read_bytes(P path, Type *t, Type *e) {
  R r = host_Files_read(path, t, e);
  if (!r.err) ((P)r.v)->ty = &Ty_Bytes;
  return r;
}
static R host_Files_write(P path, P text, Type *t, Type *e) {
  FILE *f = fopen(S(path)->b, "wb");
  bool ok = f && fwrite(S(text)->b, 1, S(text)->len, f) == (size_t)S(text)->len;
  if (f) ok = !fclose(f) && ok;
  rel(text);
  if (!ok) return (R){1, (I)file_error(e, path)};
  rel(path);
  return (R){0, 0};
}
static R host_Files_write_program(P path, P code, Type *t, Type *e) {
  remove(S(path)->b);
  R r = host_Files_write(keep(path), code, t, e);
  if (!r.err) chmod(S(path)->b, 0755);
  rel(path);
  return r;
}
static R host_Files_replace(P path, P data, Type *t, Type *e) {
  Buf b = {0};
  buf_add(&b, S(path)->b, S(path)->len);
  for (char *c = b.b + 1; *b.b && *c; c++) if (*c == '/') { *c = 0; mkdir(b.b, 0777); *c = '/'; }
  char id[32];
  snprintf(id, sizeof id, ".%lld", (long long)getpid());
  buf_c(&b, id);
  P draft = buf_str(&b);
  R r = host_Files_write(keep(draft), data, t, e);
  int code = errno;
  if (r.err || rename(S(draft)->b, S(path)->b)) {
    if (r.err) rel((P)r.v); else { code = errno; remove(S(draft)->b); }
    errno = code;
    r = (R){1, (I)file_error(e, keep(path))};
  }
  rel(draft);
  rel(path);
  return r;
}
static int by_name(const void *a, const void *b) { return strcmp(S(*(P *)a)->b, S(*(P *)b)->b); }
static R host_Files_list(P path, Type *t, Type *e) {
  DIR *d = opendir(S(path)->b);
  if (!d) return (R){1, (I)file_error(e, path)};
  P out = mklist(t, 0, 8);
  for (struct dirent *f; (f = readdir(d));)
    if (strcmp(f->d_name, ".") && strcmp(f->d_name, "..")) out = rt_push(out, (I)mkstr(f->d_name, strlen(f->d_name)), t);
  closedir(d);
  rel(path);
  qsort(L(out)->v, L(out)->len, sizeof(I), by_name);
  return (R){0, (I)out};
}
static R host_Files_remove(P path, Type *t, Type *e) {
  if (remove(S(path)->b)) return (R){1, (I)file_error(e, path)};
  rel(path);
  return (R){0, 0};
}
static R host_Files_write_at(P path, I at, P data, Type *t, Type *e) {
  FILE *f = fopen(S(path)->b, "r+b");
  bool ok = f && !fseek(f, at, SEEK_SET) && fwrite(S(data)->b, 1, S(data)->len, f) == (size_t)S(data)->len;
  if (f) ok = !fclose(f) && ok;
  rel(data);
  if (!ok) return (R){1, (I)file_error(e, path)};
  rel(path);
  return (R){0, 0};
}
// The owner alone touches Agua reference counts. Workers borrow immutable inputs until publication.
typedef struct { I id, kind; bool done; I until; } Completion;
static Completion completions[64];
static I generation;
static pthread_mutex_t completion_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t completed = PTHREAD_COND_INITIALIZER;
static Completion *reserve_completion(I kind) {
  if (generation > INT64_MAX - 127) return NULL;
  for (int i = 0; i < 64; i++) if (!completions[i].id) {
    generation += 64;
    completions[i] = (Completion){generation + i, kind};
    return &completions[i];
  }
  return NULL;
}
static Completion *find_completion(P ticket, I kind) {
  I id = D(ticket)->f[0];
  Completion *c = &completions[id & 63];
  return id > 0 && id == c->id && (!kind || kind == c->kind) ? c : NULL;
}
static P wrap_data(Type *t, I tag, I value) {
  P p = mkdata(t, tag);
  D(p)->f[0] = value;
  return p;
}
static R async_error(Type *e, I tag) { return (R){1, (I)mkdata(e, tag)}; }
static I monotonic_ns(void) {
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  return now.tv_sec * 1000000000LL + now.tv_nsec;
}
static R host_Async_ready(P tickets, I wait, Type *t, Type *e) {
  P ready = NULL;
  bool valid = L(tickets)->len > 0;
  pthread_mutex_lock(&completion_lock);
  for (;;) {
    for (I i = 0; i < L(tickets)->len; i++) {
      P ticket = (P)L(tickets)->v[i];
      Completion *c = find_completion(ticket, 0);
      if (!c) { valid = false; break; }
      if (!ready && (c->kind == 4 ? monotonic_ns() >= c->until : c->done)) ready = ticket;
    }
    if (!valid || ready || !wait) break;
    if (processes && !handler_steps) {
      pthread_mutex_unlock(&completion_lock);
      bool ran = process_step();
      pthread_mutex_lock(&completion_lock);
      if (ran) continue;
      // A completion could have arrived while the lock was released.
      for (I k = 0; k < L(tickets)->len; k++) if (find_completion((P)L(tickets)->v[k], 0)->done) { ready = (P)L(tickets)->v[k]; break; }
      if (ready) break;
    }
    // The condition waits by the wall clock, which can jump. So look at the steady one at least once a second.
    I left = INT64_MAX;
    for (I i = 0; i < L(tickets)->len; i++) {
      Completion *c = find_completion((P)L(tickets)->v[i], 4);
      if (c && c->until - monotonic_ns() < left) left = c->until - monotonic_ns();
    }
    if (left == INT64_MAX) pthread_cond_wait(&completed, &completion_lock);
    else {
      left = left < 0 ? 0 : left > 1000000000 ? 1000000000 : left;
      struct timespec at;
      clock_gettime(CLOCK_REALTIME, &at);
      at.tv_sec += (at.tv_nsec + left) / 1000000000;
      at.tv_nsec = (at.tv_nsec + left) % 1000000000;
      pthread_cond_timedwait(&completed, &completion_lock, &at);
    }
  }
  pthread_mutex_unlock(&completion_lock);
  if (valid && ready) keep(ready);
  rel(tickets);
  if (!valid) return async_error(e, 1);
  return (R){0, (I)(ready ? some(t, (I)ready) : mkdata(t, 0))};
}
static R host_Timer_after(I ms, Type *t, Type *e) {
  if (ms < 0 || ms > 2147483647) return async_error(e, 4);
  Completion *c = reserve_completion(4);
  if (!c) return async_error(e, 0);
  c->until = monotonic_ns() + ms * 1000000;
  return (R){0, (I)wrap_data(t, 0, c->id)};
}
static R host_Timer_collect(P ticket, Type *t, Type *e) {
  Completion *c = find_completion(ticket, 4);
  rel(ticket);
  if (!c) return async_error(e, 1);
  if (monotonic_ns() < c->until) return (R){0, 0};
  c->id = 0;
  return (R){0, 1};
}
static R host_Timer_cancel(P ticket, Type *t, Type *e) {
  Completion *c = find_completion(ticket, 4);
  rel(ticket);
  if (!c) return async_error(e, 1);
  c->id = 0;
  return (R){0, 0};
}

// Signals. As in runtime/signals.agua, a thread for each signal waits with it blocked everywhere.
static const int signal_numbers[6] = {SIGINT, SIGTERM, SIGHUP, SIGCONT, SIGWINCH, SIGQUIT};
static sigset_t inherited_mask;
static bool mask_known;
static struct { Completion *wanted; bool watched, ignored; } signal_cells[6];
static I signal_came[64];
// A signal is about to end the program, so the worker of the children ends them first.
static bool process_worker_runs, ending, ended;
static pthread_cond_t submitted = PTHREAD_COND_INITIALIZER, children_ended = PTHREAD_COND_INITIALIZER;

// A new thread starts with these blocked. Returns what to go back to.
static sigset_t signals_held(void) {
  sigset_t held, old;
  sigemptyset(&held);
  for (int i = 0; i < 6; i++) sigaddset(&held, signal_numbers[i]);
  pthread_sigmask(SIG_BLOCK, &held, &old);
  if (!mask_known) { inherited_mask = old; mask_known = true; }
  return old;
}
static int start_thread(void *(*work)(void *), void *with) {
  sigset_t old = signals_held();
  pthread_t thread;
  int error = pthread_create(&thread, NULL, work, with);
  if (!error) pthread_detach(thread);
  pthread_sigmask(SIG_SETMASK, &old, NULL);
  return error;
}
static void nothing(int signal) {}
static void *signal_worker(void *which) {
  I i = (I)which;
  sigset_t one;
  sigemptyset(&one);
  sigaddset(&one, signal_numbers[i]);
  for (;;) {
    int got;
    if (sigwait(&one, &got)) continue;
    pthread_mutex_lock(&completion_lock);
    Completion *c = signal_cells[i].wanted;
    bool ours = c && !c->done;
    if (ours) {
      signal_came[c - completions] = i;
      c->done = true;
      pthread_cond_broadcast(&completed);
    }
    pthread_mutex_unlock(&completion_lock);
    if (ours || i == 3 || i == 4 || signal_cells[i].ignored) continue;
    struct sigaction action;
    if (getpid() == 1 || (!sigaction(signal_numbers[i], NULL, &action) && action.sa_handler == SIG_IGN)) continue;
    pthread_mutex_lock(&completion_lock);
    if (process_worker_runs) {
      struct timespec until;
      clock_gettime(CLOCK_REALTIME, &until);
      until.tv_sec++;
      ending = true;
      pthread_cond_signal(&submitted);
      while (!ended && !pthread_cond_timedwait(&children_ended, &completion_lock, &until)) {}
    }
    pthread_mutex_unlock(&completion_lock);
    pthread_sigmask(SIG_UNBLOCK, &one, NULL);
    kill(getpid(), signal_numbers[i]);
    pthread_sigmask(SIG_BLOCK, &one, NULL);
  }
}
static bool signal_watch(I i) {
  if (signal_cells[i].watched) return true;
  sigset_t old = signals_held();
#ifdef __APPLE__
  // Darwin drops a signal that the process ignores, by itself or by default, even if a thread waits for it.
  struct sigaction was;
  sigaction(signal_numbers[i], NULL, &was);
  signal_cells[i].ignored = was.sa_handler == SIG_IGN;
  if (i == 4 || signal_cells[i].ignored) signal(signal_numbers[i], nothing);
#endif
  bool ok = !start_thread(signal_worker, (void *)i);
  if (ok) sigaddset(&old, signal_numbers[i]);
  signal_cells[i].watched = ok;
  pthread_sigmask(SIG_SETMASK, &old, NULL);
  return ok;
}
static R host_Signals_next(P signals, Type *t, Type *e) {
  I bits = 0;
  for (I k = 0; k < L(signals)->len; k++) bits |= 1 << D(L(signals)->v[k])->tag;
  rel(signals);
  if (!bits) return async_error(e, 4);
  for (I i = 0; i < 5; i++) if (bits >> i & 1 && signal_cells[i].wanted) return async_error(e, 5);
  Completion *c = reserve_completion(5);
  if (!c) return async_error(e, 0);
  for (I i = 0; i < 5; i++) if (bits >> i & 1 && !signal_watch(i)) { c->id = 0; return async_error(e, 6); }
  pthread_mutex_lock(&completion_lock);
  for (I i = 0; i < 5; i++) if (bits >> i & 1) signal_cells[i].wanted = c;
  pthread_mutex_unlock(&completion_lock);
  return (R){0, (I)wrap_data(t, 0, c->id)};
}
static void signals_over(Completion *c) {
  for (I i = 0; i < 5; i++) if (signal_cells[i].wanted == c) signal_cells[i].wanted = NULL;
  c->id = 0;
}
static R host_Signals_collect(P ticket, Type *t, Type *e) {
  Completion *c = find_completion(ticket, 5);
  rel(ticket);
  if (!c) return async_error(e, 1);
  pthread_mutex_lock(&completion_lock);
  bool done = c->done;
  if (done) signals_over(c);
  pthread_mutex_unlock(&completion_lock);
  return (R){0, (I)(done ? some(t, (I)mkdata(t->vars[1].types[0], signal_came[c - completions])) : mkdata(t, 0))};
}
static R host_Signals_cancel(P ticket, Type *t, Type *e) {
  Completion *c = find_completion(ticket, 5);
  rel(ticket);
  if (!c) return async_error(e, 1);
  pthread_mutex_lock(&completion_lock);
  bool done = c->done;
  if (!done) signals_over(c);
  pthread_mutex_unlock(&completion_lock);
  return done ? async_error(e, 3) : (R){0, 0};
}

typedef struct { I id; bool busy; int fd; P opened; } Stream;
typedef struct {
  Completion *completion;
  P request;
  Stream *stream;
  bool claimed, cancelled;
  int error;
  struct stat info;
  char *data;
  ssize_t count;
} FileJob;
static Stream streams[64];
static FileJob file_jobs[64];
static FileJob *queue[16];
static unsigned head, tail, workers, outstanding;
static pthread_cond_t work_available = PTHREAD_COND_INITIALIZER;

// For each entry its kind as a byte, then its name with a zero.
static int read_folder(const char *path, FileJob *job) {
  int fd = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) return errno;
  DIR *dir = fdopendir(fd);
  if (!dir) { int error = errno; close(fd); return error; }
  int error = 0;
  size_t room = 0;
  while (!error) {
    errno = 0;
    struct dirent *entry = readdir(dir);
    if (!entry) { error = errno; break; }
    const char *name = entry->d_name;
    if (!strcmp(name, ".") || !strcmp(name, "..")) continue;
    size_t n = strlen(name) + 2;
    if (job->count + n > room) {
      room = room * 2 + 65536;
      job->data = realloc(job->data, room);
      if (!job->data) { error = ENOMEM; break; }
    }
    struct stat st;
    bool known = !fstatat(fd, name, &st, AT_SYMLINK_NOFOLLOW);
    if (!known && errno != ENOENT) error = errno;
    job->data[job->count] = !known ? 3 : S_ISREG(st.st_mode) ? 0 : S_ISDIR(st.st_mode) ? 1 : S_ISLNK(st.st_mode) ? 2 : 3;
    memcpy(job->data + job->count + 1, name, n - 1);
    job->count += n;
  }
  closedir(dir);
  return error;
}
static int by_entry_name(const void *a, const void *b) { return strcmp(S(D(*(P *)a)->f[0])->b, S(D(*(P *)b)->f[0])->b); }
static int run_file_job(FileJob *job) {
  Data *r = D(job->request);
  const char *path = r->tag < 7 ? S(r->f[0])->b : NULL;
  int fd = job->stream ? job->stream->fd : -1;
  switch (r->tag) {
    case 0: return lstat(path, &job->info) ? errno : 0;
    case 1: return mkdir(path, 0777) ? errno : 0;
    case 2: return rename(path, S(r->f[1])->b) ? errno : 0;
    case 3: return read_folder(path, job);
    case 4: return (job->data = realpath(path, NULL)) ? 0 : errno;
    case 5: case 6:
      job->stream->fd = open(path, O_CLOEXEC | (r->tag == 5 ? O_RDONLY : O_WRONLY | O_TRUNC | O_CREAT), 0666);
      return job->stream->fd < 0 ? errno : 0;
    case 7:
      do job->count = read(fd, job->data, r->f[1]); while (job->count < 0 && errno == EINTR);
      return job->count < 0 ? errno : 0;
    case 8: {
      Str *s = S(r->f[1]);
      for (I i = 0; i < s->len;) {
        ssize_t n = write(fd, s->b + i, s->len - i);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return n ? errno : EIO;
        i += n;
      }
      return 0;
    }
    default: return close(fd) ? errno : 0;
  }
}
static void *file_worker(void *unused) {
  pthread_mutex_lock(&completion_lock);
  for (;;) {
    while (head == tail) pthread_cond_wait(&work_available, &completion_lock);
    FileJob *job = queue[head++ % 16];
    job->claimed = true;
    pthread_mutex_unlock(&completion_lock);
    if (!job->cancelled) job->error = run_file_job(job);
    pthread_mutex_lock(&completion_lock);
    job->completion->done = true;
    pthread_cond_signal(&completed);
  }
}
static bool valid_path(P path) {
  return S(path)->len > 0 && S(path)->len <= 65535 && !memchr(S(path)->b, 0, S(path)->len);
}
static R host_FileSystem_start(P request, Type *t, Type *e) {
  Data *r = D(request);
  P arg = (P)r->f[0];
  Stream *s = NULL;
  int error = 4;
  if (r->tag < 7 && (!valid_path(arg) || (r->tag == 2 && !valid_path((P)r->f[1])))) goto bad;
  if (r->tag == 5 || r->tag == 6) {
    for (int i = 0; i < 64; i++) if (!streams[i].id) { s = &streams[i]; break; }
    if (!s) { error = 0; goto bad; }
  } else if (r->tag >= 7) {
    I id = D(arg)->f[0];
    s = &streams[id & 63];
    if (id <= 0 || s->id != id) goto bad;
    if (s->busy) { error = 5; goto bad; }
    if (r->tag == 7 && (r->f[1] <= 0 || r->f[1] > 1048576 || D(s->opened)->tag != 5)) goto bad;
    if (r->tag == 8 && (S(r->f[1])->len > 1048576 || D(s->opened)->tag != 6)) goto bad;
  }
  if (outstanding >= 16) { error = 0; goto bad; }
  if (workers < 4 && workers <= outstanding) {
    if (start_thread(file_worker, NULL)) { error = 6; goto bad; }
    workers++;
  }
  Completion *c = reserve_completion(1);
  if (!c) { error = 0; goto bad; }
  if (s) {
    if (r->tag < 7) s->id = generation + (s - streams);
    s->busy = true;
  }
  FileJob *job = &file_jobs[c - completions];
  *job = (FileJob){c, request, s};
  if (r->tag == 7) job->data = alloc(r->f[1]);
  outstanding++;
  pthread_mutex_lock(&completion_lock);
  queue[tail++ % 16] = job;
  pthread_cond_signal(&work_available);
  pthread_mutex_unlock(&completion_lock);
  return (R){0, (I)wrap_data(t, 0, c->id)};
bad:
  rel(request);
  return async_error(e, error);
}
static R host_FileSystem_cancel(P ticket, Type *t, Type *e) {
  Completion *c = find_completion(ticket, 1);
  rel(ticket);
  if (!c) return async_error(e, 1);
  FileJob *job = &file_jobs[c - completions];
  pthread_mutex_lock(&completion_lock);
  bool late = job->claimed || job->cancelled;
  if (!late) job->cancelled = true;
  pthread_mutex_unlock(&completion_lock);
  return late ? async_error(e, 3) : (R){0, 0};
}
static P file_result(FileJob *job, Type *t) {
  switch (D(job->request)->tag) {
    case 0: {
      struct stat st = job->info;
      P info = mkdata(t->vars[1].types[0], 0);
      D(info)->f[0] = S_ISDIR(st.st_mode);
      D(info)->f[1] = S_ISLNK(st.st_mode);
      D(info)->f[2] = st.st_size;
#ifdef __APPLE__
      struct timespec mtime = st.st_mtimespec;
#else
      struct timespec mtime = st.st_mtim;
#endif
      D(info)->f[3] = (I)mtime.tv_sec * 1000 + mtime.tv_nsec / 1000000;
      return wrap_data(t, 1, (I)info);
    }
    case 3: {
      Type *list = t->vars[2].types[0], *entry = list->elem, *kind = entry->vars[0].types[1];
      P out = mklist(list, 0, 8);
      for (char *p = job->data; job->count && p < job->data + job->count; p += strlen(p + 1) + 2) {
        P e = mkdata(entry, 0);
        D(e)->f[0] = (I)mkstr(p + 1, strlen(p + 1));
        D(e)->f[1] = (I)mkdata(kind, *p);
        out = rt_push(out, (I)e, list);
      }
      qsort(L(out)->v, L(out)->len, sizeof(I), by_entry_name);
      return wrap_data(t, 2, (I)out);
    }
    case 4: return wrap_data(t, 3, (I)mkstr(job->data, strlen(job->data)));
    case 5: case 6: return wrap_data(t, 4, (I)wrap_data(t->vars[4].types[0], 0, job->stream->id));
    case 7: {
      if (!job->count) return mkdata(t, 6);
      P bytes = mkstr(job->data, job->count);
      bytes->ty = &Ty_Bytes;
      return wrap_data(t, 5, (I)bytes);
    }
    default: return mkdata(t, 0);
  }
}
static R host_FileSystem_collect(P ticket, Type *t, Type *e) {
  Completion *c = find_completion(ticket, 1);
  rel(ticket);
  if (!c) return async_error(e, 1);
  pthread_mutex_lock(&completion_lock);
  bool ready = c->done;
  pthread_mutex_unlock(&completion_lock);
  if (!ready) return (R){0, (I)mkdata(t, 0)};
  FileJob *job = &file_jobs[c - completions];
  Stream *s = job->stream;
  I op = D(job->request)->tag;
  R answer;
  if (job->cancelled) answer = async_error(e, 2);
  else if (job->error) {
    P path = keep((P)D(op >= 7 ? s->opened : job->request)->f[0]);
    errno = job->error;
    answer = (R){1, (I)wrap_data(e, 7, (I)file_error(e->vars[7].types[0], path))};
  } else answer = (R){0, (I)some(t, (I)file_result(job, t->vars[1].types[0]))};
  if (s) s->busy = false;
  if (op == 5 || op == 6) {
    if (answer.err) s->id = 0; else s->opened = keep(job->request);
  }
  if (op == 9 && !job->cancelled) { rel(s->opened); s->id = 0; }
  rel(job->request);
  free(job->data);
  c->id = 0;
  outstanding--;
  return answer;
}
static R host_SecureRandom_bytes(I count, Type *t, Type *e) {
  if (count < 0 || count > 16777216) return (R){1, (I)mkdata(e, 0)};
  Str *s = alloc(sizeof *s + count + 1);
  *s = (Str){{1, t}, count, count};
  for (I i = 0; i < count; i += 256) {
    if (getentropy(s->b + i, count - i > 256 ? 256 : count - i)) {
      rel((P)s);
      return (R){1, (I)mkdata(e, 1)};
    }
  }
  s->b[count] = 0;
  return (R){0, (I)s};
}
static I host_Clock_now_ms(Type *t, Type *e) {
  struct timespec ts;
  clock_gettime(CLOCK_REALTIME, &ts);
  return (I)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}
static I host_Clock_monotonic_ms(Type *t, Type *e) {
  struct timespec ts;
  if (clock_gettime(CLOCK_MONOTONIC, &ts)) trap("cannot read clock", "Clock.monotonic_ms");
  return (I)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}
static I host_Clock_pause(I ms, Type *t, Type *e) {
  struct timespec ts = {ms / 1000, ms % 1000 * 1000000};
  fflush(stdout);
  while (nanosleep(&ts, &ts) && errno == EINTR) {}
  return 0;
}
static I host_Edits_loaded(Type *t, Type *e) { return 0; }
static P host_Edits_next(I seen, Type *t, Type *e) { return seen == 0 ? mkdata(t, 0) : some(t, 0); }
static P host_Process_args(Type *t, Type *e) {
  P out = mklist(t, 0, host_argc);
  for (int i = 1; i < host_argc; i++) out = rt_push(out, (I)mkstr(host_argv[i], strlen(host_argv[i])), t);
  return out;
}
static P host_Process_program(Type *t, Type *e) {
  char path[4096];
#ifdef __APPLE__
  uint32_t size = sizeof path;
  ssize_t n = _NSGetExecutablePath(path, &size) ? -1 : (ssize_t)strlen(path);
#else
  ssize_t n = readlink("/proc/self/exe", path, sizeof path);
#endif
  if (n < 0) { fflush(stdout); fputs("cannot find the file of this program\n", stderr); exit(102); }
  return mkstr(path, n);
}
static P host_Process_variable(P name, Type *t, Type *e) {
  const char *v = getenv(S(name)->b);
  rel(name);
  return v ? some(t, (I)mkstr(v, strlen(v))) : mkdata(t, 0);
}

static bool command_ok(P command) {
  if (!L(command)->len || !S(L(command)->v[0])->len) return false;
  for (I i = 0; i < L(command)->len; i++) {
    Str *arg = S(L(command)->v[i]);
    if (memchr(arg->b, 0, arg->len)) return false;
  }
  return true;
}
// Only the pipe worker blocks SIGPIPE. Children inherit the mask it started with.
// Keep fork out of the interval between pipe and FD_CLOEXEC on either end.
static pthread_mutex_t inheritance = PTHREAD_MUTEX_INITIALIZER;
// The number of the new process, or less than 0.
static pid_t launch(P command, int *streams, const char *folder) {
  I n = L(command)->len;
  char **argv = alloc((n + 1) * sizeof *argv);
  for (I i = 0; i < n; i++) argv[i] = S(L(command)->v[i])->b;
  argv[n] = 0;
  const char *path = getenv("PATH");
  if (!path) path = "/usr/bin:/bin";
  size_t name = strlen(argv[0]);
  char *file = strchr(argv[0], '/') ? NULL : alloc(strlen(path) + name + 3);
  fflush(stdout);
  pthread_mutex_lock(&inheritance);
  pid_t pid = fork();
  if (pid) pthread_mutex_unlock(&inheritance);
  if (!pid) {
    for (int i = 0; i < 6; i++) if (signal_cells[i].ignored) signal(signal_numbers[i], SIG_IGN);
    if (mask_known && sigprocmask(SIG_SETMASK, &inherited_mask, NULL)) _exit(127);
    if (folder && chdir(folder)) _exit(127);
    if (streams) for (int i = 0; i < 3; i++) if (dup2(streams[i], i) < 0) _exit(127);
    if (streams) setpgid(0, 0);
    // execvp runs unrecognized files through sh. Search PATH with execv, like the native runtime.
    if (!file) {
      execv(argv[0], argv);
    } else {
      for (;;) {
        size_t len = 0;
        while (path[len] && path[len] != ':') len++;
        memcpy(file, len ? path : ".", len ? len : 1);
        size_t end = len ? len : 1;
        file[end] = '/';
        memcpy(file + end + 1, argv[0], name + 1);
        execv(file, argv);
        if (!path[len]) break;
        path += len + 1;
      }
    }
    _exit(127);
  }
  if (pid > 0 && streams) setpgid(pid, pid);
  free(file);
  free(argv);
  return pid;
}
static I wait_child(pid_t pid) {
  int status = 127 << 8;
  if (pid > 0) while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
  return WIFSIGNALED(status) ? 128 + WTERMSIG(status) : WEXITSTATUS(status);
}
static I host_Process_run(P command, Type *t, Type *e) {
  pid_t pid = command_ok(command) ? launch(command, NULL, NULL) : -1;
  rel(command);
  return wait_child(pid);
}
static I host_Process_start(P command, Type *t, Type *e) {
  pid_t pid = command_ok(command) ? launch(command, NULL, NULL) : -1;
  rel(command);
  if (pid < 0) { fflush(stdout); fputs("cannot start another program\n", stderr); exit(102); }
  return pid;
}
// Only looks, so that asking again gives the same answer.
static P host_Process_ended(I id, Type *t, Type *e) {
  siginfo_t info = {0};
  if (waitid(P_PID, (id_t)id, &info, WEXITED | WNOHANG | WNOWAIT)) {
    fflush(stdout); fputs("only a program from `start` can be asked how it ended\n", stderr); exit(102);
  }
  if (!info.si_pid) return mkdata(t, 0);
  return some(t, info.si_code == CLD_EXITED ? info.si_status & 255 : 128 + (info.si_status & 255));
}
static I host_Process_is_running(I id, Type *t, Type *e) { return id > 0 && !kill((pid_t)id, 0); }

typedef struct Job {
  Completion *completion;
  P commands, dir;
  I n, sent, error;
  bool claimed, cancelled, finishing;
  P data[3];
  struct pollfd streams[3];
  pid_t children[];
} Job;
static Job *jobs[64];
static void *process_worker(void *unused);
static void free_job(Job *j) {
  rel(j->commands); rel(j->dir);
  for (int i = 0; i < 3; i++) rel(j->data[i]);
  free(j);
}
static R interrupt_job(P ticket, bool running, Type *e) {
  Completion *c = find_completion(ticket, 2);
  rel(ticket);
  if (!c) return async_error(e, 1);
  pthread_mutex_lock(&completion_lock);
  Job *j = jobs[c - completions];
  bool late = j->claimed != running || j->cancelled || j->finishing;
  if (!late) j->cancelled = true;
  pthread_mutex_unlock(&completion_lock);
  return late ? async_error(e, 3) : (R){0, 0};
}
static R host_Subprocess_cancel(P ticket, Type *t, Type *e) { return interrupt_job(ticket, false, e); }
static R host_Subprocess_stop(P ticket, Type *t, Type *e) { return interrupt_job(ticket, true, e); }
static bool make_pipe(int *reader, int *writer) {
  int fd[2];
  pthread_mutex_lock(&inheritance);
  bool ok = !pipe(fd);
  if (ok && (fd[0] < 3 || fd[1] < 3 || fcntl(fd[0], F_SETFD, FD_CLOEXEC) || fcntl(fd[1], F_SETFD, FD_CLOEXEC))) {
    close(fd[0]); close(fd[1]); ok = false;
  }
  pthread_mutex_unlock(&inheritance);
  if (ok) { *reader = fd[0]; *writer = fd[1]; }
  return ok;
}
static R host_Subprocess_start(P commands, P input, P dir, Type *t, Type *e) {
  I n = L(commands)->len;
  Str *folder = D(dir)->tag ? S(D(dir)->f[0]) : NULL;
  bool valid = n && (!folder || (folder->len && !memchr(folder->b, 0, folder->len)));
  for (I i = 0; i < n; i++) valid = valid && command_ok((P)L(commands)->v[i]);
  if (!valid) {
    rel(commands); rel(input); rel(dir);
    return (R){1, (I)mkdata(e, 0)};
  }
  static bool started;
  if (!started) {
    if (start_thread(process_worker, NULL)) { rel(commands); rel(input); rel(dir); return async_error(e, 1); }
    started = true;
    for (I i = 0; i < 3; i++) signal_watch(i);
    pthread_mutex_lock(&completion_lock);
    process_worker_runs = true;
    pthread_mutex_unlock(&completion_lock);
  }
  Completion *c = reserve_completion(2);
  if (!c) { rel(commands); rel(input); rel(dir); return async_error(e, 5); }
  Job *j = alloc(sizeof *j + n * sizeof(pid_t));
  *j = (Job){.completion=c, .commands=commands, .dir=dir, .data={input, rt_empty_bytes(NULL), rt_empty_bytes(NULL)},
             .streams={{-1, POLLOUT}, {-1, POLLIN}, {-1, POLLIN}}};
  pthread_mutex_lock(&completion_lock);
  jobs[c - completions] = j;
  pthread_cond_signal(&submitted);
  pthread_mutex_unlock(&completion_lock);
  return (R){0, (I)wrap_data(t, 0, c->id)};
}
static bool launch_job(Job *j) {
  P commands = j->commands;
  I n = L(commands)->len;
  Str *folder = D(j->dir)->tag ? S(D(j->dir)->f[0]) : NULL;
  int child[3] = {-1, -1, -1}, next = -1;
  struct sigaction action;
  bool ok = !sigaction(SIGCHLD, NULL, &action) && action.sa_handler != SIG_IGN && !(action.sa_flags & SA_NOCLDWAIT)
    && make_pipe(&child[0], &j->streams[0].fd) && make_pipe(&j->streams[2].fd, &child[2]);
  for (I i = 0; ok && i < n; i++) {
    ok = make_pipe(i + 1 == n ? &j->streams[1].fd : &next, &child[1]);
    if (!ok) break;
    pid_t pid = launch((P)L(commands)->v[i], child, folder ? folder->b : NULL);
    close(child[0]); close(child[1]);
    child[0] = next; next = child[1] = -1;
    if (pid > 0) j->children[j->n++] = pid; else ok = false;
  }
  for (int i = 0; i < 3; i++) {
    if (child[i] >= 0) close(child[i]);
    if (ok && fcntl(j->streams[i].fd, F_SETFL, O_NONBLOCK)) ok = false;
#ifdef F_SETNOSIGPIPE
    // Darwin sends SIGPIPE to the process, where the thread that blocks it cannot stop it.
    if (ok && !i && fcntl(j->streams[i].fd, F_SETNOSIGPIPE, 1)) ok = false;
#endif
  }
  if (ok && !S(j->data[0])->len) { close(j->streams[0].fd); j->streams[0].fd = -1; }
  return ok;
}
static bool transfer(Job *j, int i) {
  int fd = j->streams[i].fd;
  P b = j->data[i];
  ssize_t n;
  if (i == 0) {
    I left = S(b)->len - j->sent;
    n = write(fd, S(b)->b + j->sent, left > 65536 ? 65536 : left);
    if (n < 0 && errno == EPIPE) n = 0;
    if (n > 0 && (j->sent += n) == S(b)->len) n = 0;
  } else {
    // The owner alone uses the reference-counted release list.
    if (S(b)->cap - S(b)->len < 4096) {
      I cap = (S(b)->len + 4096) * 2;
      b = realloc(b, sizeof(Str) + cap + 1);
      if (!b) return false;
      j->data[i] = b;
      S(b)->cap = cap;
    }
    I room = S(b)->cap - S(b)->len;
    n = read(fd, S(b)->b + S(b)->len, room > 65536 ? 65536 : room);
    if (n > 0) S(b)->len += n;
  }
  if (!n) { close(fd); j->streams[i].fd = -1; }
  return n >= 0 || errno == EINTR || errno == EAGAIN;
}
static int pump_job(Job *j) {
  for (int i = 0; i < 3; i++) if (j->streams[i].fd >= 0 && !transfer(j, i)) return 2;
  for (int i = 0; i < 3; i++) if (j->streams[i].fd >= 0) return -1;
  for (I i = 0; i < j->n; i++) {
    siginfo_t info = {0};
    if (waitid(P_PID, j->children[i], &info, WEXITED | WNOHANG | WNOWAIT) && errno != EINTR) return 2;
    if (!info.si_pid) return -1;
  }
  return 0;
}
static void end_groups(Job *j) { for (I k = 0; k < j->n; k++) kill(-j->children[k], SIGKILL); }
static void *process_worker(void *unused) {
  sigset_t blocked;
  sigemptyset(&blocked);
  sigaddset(&blocked, SIGPIPE);
  bool safe = !pthread_sigmask(SIG_BLOCK, &blocked, NULL);
  pthread_mutex_lock(&completion_lock);
  for (;;) {
    struct pollfd polls[192];
    int count = 0;
    if (ending && !ended) {
      for (int i = 0; i < 64; i++) if (jobs[i] && !jobs[i]->finishing) end_groups(jobs[i]);
      ended = true;
      pthread_cond_broadcast(&children_ended);
      pthread_mutex_unlock(&completion_lock);
      sleep(1);
      pthread_mutex_lock(&completion_lock);
    }
    for (int i = 0; i < 64; i++) {
      Job *j = jobs[i];
      if (!j || j->finishing) continue;
      bool start = !j->claimed, cancelled = j->cancelled;
      j->claimed = true;
      pthread_mutex_unlock(&completion_lock);
      int result = cancelled ? 4 : start && (!safe || !launch_job(j)) ? 1 : pump_job(j);
      pthread_mutex_lock(&completion_lock);
      if (result < 0 && !j->cancelled) {
        for (int k = 0; k < 3; k++) polls[count++] = j->streams[k];
        continue;
      }
      j->finishing = true;
      j->error = j->cancelled ? 4 : result;
      pthread_mutex_unlock(&completion_lock);
      for (int k = 0; k < 3; k++) if (j->streams[k].fd >= 0) close(j->streams[k].fd);
      if (j->error) end_groups(j);
      for (I k = 0; k < j->n; k++) j->children[k] = wait_child(j->children[k]);
      pthread_mutex_lock(&completion_lock);
      j->completion->done = true;
      pthread_cond_signal(&completed);
    }
    if (!count) {
      bool pending = ending && !ended;
      for (int i = 0; i < 64; i++) if (jobs[i] && !jobs[i]->claimed) pending = true;
      if (!pending) pthread_cond_wait(&submitted, &completion_lock);
    } else {
      pthread_mutex_unlock(&completion_lock);
      poll(polls, count, 1);
      pthread_mutex_lock(&completion_lock);
    }
  }
}
static R host_Subprocess_collect(P ticket, Type *t, Type *e) {
  Completion *c = find_completion(ticket, 2);
  rel(ticket);
  if (!c) return async_error(e, 3);
  pthread_mutex_lock(&completion_lock);
  Job *j = c->done ? jobs[c - completions] : NULL;
  if (j) { jobs[c - completions] = NULL; c->id = 0; }
  pthread_mutex_unlock(&completion_lock);
  if (!j) return (R){0, (I)mkdata(t, 0)};
  if (j->error) { I error = j->error; free_job(j); return async_error(e, error); }
  Type *output = t->vars[1].types[0];
  P result = mkdata(output, 0), statuses = mklist(output->vars[0].types[0], j->n, j->n);
  for (I i = 0; i < j->n; i++) L(statuses)->v[i] = j->children[i];
  D(result)->f[0] = (I)statuses;
  D(result)->f[1] = (I)keep(j->data[1]);
  D(result)->f[2] = (I)keep(j->data[2]);
  free_job(j);
  return (R){0, (I)some(t, (I)result)};
}
static P host_Process_platform(Type *t, Type *e) {
#if defined(__APPLE__) && TARGET_OS_SIMULATOR
  const char *p = "ios-sim-arm64";
#elif defined(__APPLE__) && TARGET_OS_IPHONE
  const char *p = "ios-arm64";
#elif defined(__ANDROID__)
  const char *p = "android-arm64";
#elif defined(__APPLE__) && defined(__x86_64__)
  const char *p = "macos-x64";
#elif defined(__APPLE__)
  const char *p = "macos-arm64";
#elif defined(__aarch64__)
  const char *p = "linux-arm64";
#else
  const char *p = "linux-x64";
#endif
  return mkstr(p, strlen(p));
}
static I host_Process_exit(I code, Type *t, Type *e) { exit((int)code); }
// A new, empty directory for scratch files. The caller removes it.
static P host_Process_temp_dir(Type *t, Type *e) {
  const char *base = getenv("TMPDIR");
#ifdef __ANDROID__
  const char *usual = "/data/local/tmp";
#else
  const char *usual = "/tmp";
#endif
  char path[4096];
  snprintf(path, sizeof path, "%s/agua-XXXXXX", base && *base ? base : usual);
  if (!mkdtemp(path)) { fprintf(stderr, "cannot create %s: %s\n", path, strerror(errno)); exit(102); }
  return mkstr(path, strlen(path));
}

// ---- Searching for counterexamples ----
//
// An input is built from a tape of numbers. Shrinking edits the tape and rebuilds the input, so one shrinker works for
// every type. Zero always means the simplest choice.
#ifdef AGUA_TEST

typedef struct {
  const char *name, *pos;
  bool contract;
  I n;
  Type *const *types;
  bool (*pre)(I *);
  bool (*run)(I *); // false when the function returned a failure, which leaves `ensures` unchecked
} Case;

#define TAPE_MAX 4096
typedef struct { uint64_t v[TAPE_MAX]; I n, pos; bool replay, bad; } Tape;
static uint64_t rng;
static const I *pool_ints; static I n_pool_ints;
static const P *pool_strs; static I n_pool_strs;

// Values already in the input being built. Reusing them makes lookups hit and duplicates appear.
static I seen_ints[32], seen_strs[32], n_seen_ints, n_seen_strs;

static uint64_t roll(uint64_t bound) {
  rng ^= rng << 13; rng ^= rng >> 7; rng ^= rng << 17;
  return rng % bound;
}
// The next choice: read from the tape on a replay, otherwise `fresh`, which is written to it.
static uint64_t choice(Tape *t, uint64_t fresh) {
  if (t->pos >= TAPE_MAX) { t->bad = true; return 0; }
  uint64_t v = !t->replay ? fresh : t->pos < t->n ? t->v[t->pos] : 0;
  t->v[t->pos++] = v;
  return v;
}
static uint64_t draw(Tape *t, uint64_t bound) { return choice(t, t->replay ? 0 : roll(bound)) % bound; }

static I pick_int(void) {
  // Mostly small numbers, then ones already used or near the program's own literals, then up to 32 bits.
  uint64_t k = roll(8);
  if (k == 5 && n_seen_ints) return seen_ints[roll(n_seen_ints)];
  if (k == 6 && n_pool_ints) return pool_ints[roll(n_pool_ints)] + (I)roll(3) - 1;
  I max = k == 7 ? 1ll << 32 : k < 3 ? 10 : 100;
  return (I)roll(2 * max + 1) - max;
}

// How deeply values of a type must nest, so generation can stop. 9 stands for "too deep".
static I height(const Type *t, I fuel);
static I var_height(const Variant *v, I fuel) {
  I h = 0;
  for (I i = 0; i < v->n; i++) { I x = height(v->types[i], fuel); if (x > h) h = x; }
  return h;
}
static I height(const Type *t, I fuel) {
  if (t->kind != T_DATA) return 0;
  if (!fuel) return 9;
  I best = 9;
  for (I i = 0; i < t->nvars && best; i++) { I h = var_height(&t->vars[i], fuel - 1); if (h < best) best = h; }
  return best + 1 > 9 ? 9 : best + 1;
}

static I gen(Type *t, Tape *tape, I depth) {
  if (depth > 40) tape->bad = true;
  if (tape->bad) longjmp(*search_jmp, CASE_TOO_LONG);
  switch (t->kind) {
  case T_UNIT: return 0;
  case T_BOOL: return draw(tape, 2);
  case T_FLOAT: {
    I bits = draw(tape, INT64_C(9218868437227405312));
    return bits && draw(tape, 2) ? bits | INT64_MIN : bits;
  }
  case T_INT: {
    // However it was picked, the tape holds the number itself: 0, -1, 1, -2.. as 0, 1, 2, 3.., so it can shrink.
    I n = tape->replay ? 0 : pick_int();
    uint64_t v = choice(tape, n < 0 ? 2 * (uint64_t)-n - 1 : 2 * (uint64_t)n);
    n = v & 1 ? -(I)(v / 2) - 1 : (I)(v / 2);
    if (n_seen_ints < 32) seen_ints[n_seen_ints++] = n;
    return n;
  }
  case T_STR: {
    uint64_t k = draw(tape, 8);
    if (k >= 5 && n_seen_strs) return (I)keep((P)seen_strs[draw(tape, n_seen_strs)]);
    if (k == 4 && n_pool_strs) return (I)keep(pool_strs[draw(tape, n_pool_strs)]);
    static const char *const chars[] = {"a", "b", "c", "A", "0", "1", "9", " ", ",", "-", "\n", "\"", "é", "水"};
    Buf b = {0};
    buf_c(&b, "");
    while (b.len < 24 && draw(tape, 5)) buf_c(&b, chars[draw(tape, sizeof chars / sizeof *chars)]);
    P s = buf_str(&b);
    if (n_seen_strs < 32) seen_strs[n_seen_strs++] = (I)keep(s);
    return (I)s;
  }
  case T_LIST: {
    P xs = mklist(t, 0, 4);
    I max = depth < 3 ? 12 : depth < 6 ? 2 : 0;
    while (L(xs)->len < max && draw(tape, 6)) xs = rt_push(xs, gen(t->elem, tape, depth + 1), t);
    return (I)xs;
  }
  case T_BYTES: {
    P b = rt_empty_bytes(t);
    while (S(b)->len < 24 && draw(tape, 5)) b = rt_push_bytes(b, draw(tape, 256), 1, t);
    return (I)b;
  }
  case T_MAP: {
    P m = rt_map(t);
    I max = depth < 3 ? 8 : depth < 6 ? 2 : 0;
    for (I n = 0; n < max && draw(tape, 6); n++) {
      I k = gen(t->elem, tape, depth + 1);
      m = rt_put(m, k, gen(t->val, tape, depth + 1), t);
    }
    return (I)m;
  }
  }
  // Shallow variants come first, so a zero picks one. Deep in a value, only the shallowest are allowed.
  I order[t->nvars], heights[t->nvars], n = 0;
  for (I h = 0; h <= 9; h++)
    for (I i = 0; i < t->nvars; i++)
      if (var_height(&t->vars[i], 8) == h) { heights[n] = h; order[n++] = i; }
  I allowed = n;
  if (depth >= 5) for (allowed = 1; allowed < n && heights[allowed] == heights[0]; allowed++) {}
  I tag = allowed > 1 ? order[draw(tape, allowed)] : order[0];
  P o = mkdata(t, tag);
  for (I i = 0; i < t->vars[tag].n; i++) D(o)->f[i] = gen(t->vars[tag].types[i], tape, depth + 1);
  if (t->inv && !t->inv(o)) longjmp(*search_jmp, CASE_TOO_LONG);
  return (I)o;
}

enum { PASSED, FAILED, SKIPPED };
static I args[64], n_args; // the current input, owned until the next one
static Type *const *arg_types;

static int try_case(const Case *c, Tape *tape) {
  jmp_buf jmp;
  volatile bool running = false;
  search_jmp = &jmp;
  search_steps = 0;
  dying = 0;
  tape->pos = 0;
  tape->bad = false;
  while (n_seen_strs) rel((P)seen_strs[--n_seen_strs]);
  n_seen_ints = 0;
  while (n_args) if (boxed(arg_types[--n_args])) rel((P)args[n_args]);
  arg_types = c->types;
  int out = PASSED;
  switch (setjmp(jmp)) {
  case 0:
    for (I i = 0; i < c->n; i++) { args[i] = gen(c->types[i], tape, 0); n_args = i + 1; }
    if (c->pre && !c->pre(args)) { out = SKIPPED; break; }
    running = true;
    if (!c->run(args)) out = SKIPPED;
    break;
  case CASE_FAILED: out = running ? FAILED : SKIPPED; break;
  default: out = SKIPPED;
  }
  search_jmp = 0;
  return out;
}

// Keeps `next` if it still fails in the same place.
static bool better(const Case *c, Tape *best, Tape *next, const char *pos) {
  next->replay = true;
  if (try_case(c, next) != FAILED || strcmp(trap_pos, pos)) return false;
  next->n = next->pos;
  *best = *next;
  return true;
}
static void shrink(const Case *c, Tape *best) {
  static Tape next;
  const char *pos = trap_pos;
  best->n = best->pos;
  I budget = 4000;
  for (bool progress = true; progress && budget > 0;) {
    progress = false;
    for (I size = 8; size; size /= 2) // delete runs of choices
      for (I i = best->n - size; i >= 0 && budget-- > 0; i--) {
        if (i + size > best->n) continue;
        next = *best;
        memmove(next.v + i, next.v + i + size, (next.n - i - size) * sizeof *next.v);
        next.n -= size;
        progress |= better(c, best, &next, pos);
      }
    for (I i = 0; i < best->n; i++) { // then make each choice as small as it can be
      uint64_t lo = 0, step = 1;
      while (i < best->n && lo < best->v[i] && budget-- > 0) {
        next = *best;
        next.v[i] = lo;
        if (better(c, best, &next, pos)) { progress = true; break; }
        // Smaller numbers failed to reproduce it; close in on the current one, keeping its parity (its sign).
        uint64_t gap = best->v[i] - lo;
        step = gap / 2;
        lo = gap <= 2 ? lo + 1 : best->v[i] - (step & ~1ull);
      }
    }
    for (I i = 0; i < best->n; i++) // and lower pairs together, for numbers that only fail relative to each other
      for (I j = i + 1; j < best->n && j < i + 16; j++) {
        uint64_t by = best->v[i] < best->v[j] ? best->v[i] : best->v[j];
        for (by &= ~1ull; by && budget-- > 0; by = by / 2 & ~1ull) {
          next = *best;
          next.v[i] -= by;
          next.v[j] -= by;
          if (better(c, best, &next, pos)) { progress = true; break; }
        }
      }
  }
  best->replay = true;
  try_case(c, best); // leaves the arguments and message of the smallest failure
}

static bool run_case(const Case *c, I runs) {
  static Tape tape;
  I passed = 0, tries = 0, limit = c->n ? runs : 1;
  rng = 0x9E3779B97F4A7C15;
  search_limit = c->n ? 2000000 : 2000000000;
  // Give up on a precondition that almost nothing meets, and on a function that keeps running out of steps.
  I total_steps = 0;
  while (passed < limit && tries < limit * 20 && total_steps < 400000000) {
    tape.replay = false;
    int out = try_case(c, &tape);
    total_steps += search_steps;
    tries++;
    if (out == PASSED) passed++;
    if (out != FAILED) continue;
    if (c->n) shrink(c, &tape);
    printf("FAIL  %s\n", c->name);
    if (c->n) {
      Buf b = {0};
      for (I i = 0; i < c->n; i++) { if (i) buf_c(&b, ", "); show(&b, args[i], c->types[i]); }
      printf("  counterexample: %s(%s)\n", c->contract ? c->name : "", b.b);
      free(b.b);
    }
    printf("  %s\n    at %s\n", trap_msg, trap_pos);
    return false;
  }
  if (!passed) {
    printf("FAIL  %s\n  %s\n    at %s\n", c->name,
           c->n ? "none of the inputs tried could be checked: they broke `requires`, returned a failure or ran too long" : "ran too long", c->pos);
    return false;
  }
  if (!c->n) printf("ok    %s\n", c->name);
  else printf("ok    %s: held for %lld inputs%s\n", c->name, (long long)passed, passed < limit ? " (few inputs got that far)" : "");
  return true;
}

static int run_cases(const Case *cases, I n, I runs) {
  if (!n) { puts("nothing to test: write a `test`, or give a function a `requires` or `ensures`"); return 1; }
  I failed = 0;
  for (I i = 0; i < n; i++) failed += !run_case(&cases[i], runs);
  printf("\n%lld passed, %lld failed\n", (long long)(n - failed), (long long)failed);
  return failed ? 1 : 0;
}
#endif

// ---- Generated code ----
