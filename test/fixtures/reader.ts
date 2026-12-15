export class Reader {
    view: DataView;

    constructor(view: DataView) {
        this.view = view;
    }

    /* @inline */
    #read(position: number, method: 'getInt16' | 'getUint16'): number {
        return this.view[method](position, true);
    }

    getInt16(position: number): number {
        return this.#read(position, 'getInt16');
    }

    getUint16(position: number): number {
        return this.#read(position, 'getUint16');
    }
}
