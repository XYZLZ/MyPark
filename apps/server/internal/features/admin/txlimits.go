package admin

import (
	"context"
	"fmt"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
)

// txLimits applies the admin transaction limits: a mutation waits at most 1 s
// for a lock and runs at most 2 s, so a stuck lock answers an error instead of
// queueing behind the live booking path.
const txLimits = `select set_config('statement_timeout', '2s', true), set_config('lock_timeout', '1s', true)`

// SetTxLimits sets the limits for the transaction carried by ctx. Call it
// first in every admin mutation.
func SetTxLimits(ctx context.Context) error {
	tx, err := database.MustTx(ctx)
	if err != nil {
		return fmt.Errorf("admin: set tx limits: %w", err)
	}
	if _, err := tx.Exec(ctx, txLimits); err != nil {
		return fmt.Errorf("admin: set tx limits: %w", err)
	}
	return nil
}
