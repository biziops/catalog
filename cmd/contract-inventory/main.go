// contract-inventory prints contracts/frontend-inventory.md from the repository root.
package main

import (
	"fmt"
	"os"

	"github.com/re8ch-business/catalog/internal/contract"
)

func main() {
	r, m, up, err := contract.Run(".")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Print(contract.Markdown(r, m, up))
	for _, e := range r.Errors {
		fmt.Fprintln(os.Stderr, e)
	}
	if len(r.Errors) > 0 {
		os.Exit(1)
	}
}
