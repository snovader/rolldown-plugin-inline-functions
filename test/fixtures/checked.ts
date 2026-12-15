export class Checked {
    #size(): number {
        return 1;
    }

    /* @inline */
    #read(): number {
        // Rolldown drops the call, which would read the method from `this`.
        // oxlint-disable-next-line no-inline-comments -- An annotation precedes its call
        /* @__PURE__ */ this.#size();
        return 42;
    }

    read(): number {
        return this.#read();
    }
}
