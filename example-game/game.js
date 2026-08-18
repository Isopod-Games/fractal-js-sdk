// Sample game logic — pure state, no DOM, so the integration tests can drive
// it headlessly. Mirrors sdks/love2d/game/state.lua so the two SDKs stay
// directly comparable, down to the analytics event names.

export const SHOP_ITEMS = {
  auto_clicker:  { cost: 100,  label: 'Auto Clicker',  effect: 'auto_clickers' },
  better_mouse:  { cost: 250,  label: 'Better Mouse',  effect: 'click_value' },
  golden_cursor: { cost: 1000, label: 'Golden Cursor', effect: 'click_value' }
};

const ACHIEVEMENTS = [
  { id: 'first_click',  test: (s) => s.clicks >= 1 },
  { id: 'hundred_club', test: (s) => s.clicks >= 100 },
  { id: 'first_buy',    test: (s) => s.purchases >= 1 },
  { id: 'rich',         test: (s) => s.score >= 5000 }
];

export class GameState {
  constructor() {
    this.score = 0;
    this.clicks = 0;
    this.purchases = 0;
    this.clickValue = 1;
    this.autoClickers = 0;
    this.accrual = 0;
    this.unlocked = {};
  }

  click() {
    this.clicks += 1;
    this.score += this.clickValue;
  }

  buy(itemId) {
    const item = SHOP_ITEMS[itemId];
    // Fail loudly: an unknown item is a programming error, not a refusal.
    if (!item) throw new Error(`GameState.buy: unknown shop item "${itemId}"`);
    if (this.score < item.cost) return { ok: false, reason: 'insufficient_funds' };

    this.score -= item.cost;
    this.purchases += 1;
    if (item.effect === 'auto_clickers') this.autoClickers += 1;
    else this.clickValue += 1;
    return { ok: true };
  }

  update(dt) {
    if (this.autoClickers <= 0) return;
    this.accrual += dt * this.autoClickers;
    const whole = Math.floor(this.accrual);
    if (whole >= 1) {
      this.score += whole;
      this.accrual -= whole;
    }
  }

  // Returns achievements newly unlocked by this call, and marks them.
  newlyUnlocked() {
    const fresh = [];
    for (const a of ACHIEVEMENTS) {
      if (!this.unlocked[a.id] && a.test(this)) {
        this.unlocked[a.id] = true;
        fresh.push(a.id);
      }
    }
    return fresh;
  }
}

// Wires a GameState to the SDK. Kept separate from the DOM so the integration
// tests can exercise the exact same glue the browser uses.
export function attachAnalytics(fractal, state) {
  return {
    click() {
      state.click();
      // Throttled: one event per 10 clicks, so the demo cannot flood the
      // collector while someone hammers the button.
      if (state.clicks % 10 === 0) {
        fractal.analytics.track('click', { total_clicks: state.clicks, score: Math.floor(state.score) });
      }
      for (const id of state.newlyUnlocked()) {
        fractal.analytics.track('achievement_unlocked', { achievement: id });
      }
    },

    buy(itemId) {
      const result = state.buy(itemId);
      if (result.ok) {
        fractal.analytics.track('item_purchased', { item: itemId, price: SHOP_ITEMS[itemId].cost });
        for (const id of state.newlyUnlocked()) {
          fractal.analytics.track('achievement_unlocked', { achievement: id });
        }
      } else {
        fractal.analytics.track('purchase_failed', { item: itemId, reason: result.reason });
      }
      return result;
    },

    viewScreen(name) {
      fractal.analytics.track('screen_view', { screen: name });
    },

    raiseError() {
      fractal.errors.captureError(new Error('demo error from the sample game'), {
        severity: 'error',
        handled: true
      });
    }
  };
}
