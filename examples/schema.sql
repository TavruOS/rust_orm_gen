-- Disposable demonstration schema. Run only in a development database.
CREATE SCHEMA codegen_demo;
CREATE TABLE codegen_demo.customers (
    customer_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    email text,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE codegen_demo.orders (
    order_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id bigint NOT NULL REFERENCES codegen_demo.customers(customer_id),
    total numeric(12, 2) NOT NULL,
    labels text[] NOT NULL DEFAULT '{}',
    line_count integer NOT NULL DEFAULT 1,
    doubled_count integer GENERATED ALWAYS AS (line_count * 2) STORED
);
CREATE TABLE codegen_demo.line_items (
    order_id bigint NOT NULL REFERENCES codegen_demo.orders(order_id),
    position integer NOT NULL,
    description text NOT NULL,
    unit_price numeric(12, 2) NOT NULL,
    quantity integer NOT NULL DEFAULT 1,
    PRIMARY KEY (order_id, position)
);
