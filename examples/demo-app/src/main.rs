pub mod db;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // This demo uses a trusted local connection. Supply your own TLS client in remote applications.
    let (client, connection) =
        tokio_postgres::connect(&std::env::var("DATABASE_URL")?, tokio_postgres::NoTls).await?;
    let task = tokio::spawn(connection);
    let customer = db::customers_crud::create_customers(
        &client,
        &db::customers::NewCustomers {
            name: "Ada".into(),
            email: None,
        },
    )
    .await?;
    let order = db::orders_crud::create_orders(
        &client,
        &db::orders::NewOrders {
            customer_id: customer.customer_id,
            total: rust_decimal::Decimal::new(1234, 2),
        },
    )
    .await?;
    let item = db::line_items_crud::create_line_items(
        &client,
        &db::line_items::NewLineItems {
            order_id: order.order_id,
            position: 1,
            description: "Part".into(),
            unit_price: rust_decimal::Decimal::new(1234, 2),
        },
    )
    .await?;
    assert_eq!(item.quantity, 1);
    assert_eq!(order.doubled_count, Some(2));
    assert!(order.labels.is_empty());
    let fetched = db::line_items_crud::get_line_items(&client, order.order_id, 1).await?;
    assert_eq!(fetched.description, "Part");
    println!(
        "Created customer {}, order {}, item {}",
        customer.customer_id, order.order_id, fetched.position
    );
    task.abort();
    Ok(())
}
